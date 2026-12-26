package com.yinghes.theother;

import android.content.Context;
import android.content.Intent;
import android.content.pm.PackageInfo;
import android.net.Uri;
import android.os.Build;
import android.provider.Settings;

import androidx.core.content.FileProvider;

import com.getcapacitor.JSObject;
import com.getcapacitor.Plugin;
import com.getcapacitor.PluginCall;
import com.getcapacitor.PluginMethod;
import com.getcapacitor.annotation.CapacitorPlugin;

import java.io.BufferedInputStream;
import java.io.File;
import java.io.FileInputStream;
import java.io.FileOutputStream;
import java.io.IOException;
import java.io.InputStream;
import java.net.ConnectException;
import java.net.HttpURLConnection;
import java.net.MalformedURLException;
import java.net.SocketTimeoutException;
import java.net.URL;
import java.net.UnknownHostException;
import java.util.Locale;
import java.util.concurrent.atomic.AtomicBoolean;
import java.util.concurrent.atomic.AtomicReference;

import javax.net.ssl.SSLException;

@CapacitorPlugin(name = "AppUpdater")
public class AppUpdaterPlugin extends Plugin {
    private static final int MAX_REDIRECT_HOPS = 12;
    private static final int CONNECT_TIMEOUT_MS = 25000;
    private static final int READ_TIMEOUT_MS = 45000;
    private static final String USER_AGENT = "Mozilla/5.0 (Linux; Android) TheOther-Android-Updater/2.1.0";

    private final AtomicBoolean downloading = new AtomicBoolean(false);
    private final AtomicBoolean cancelled = new AtomicBoolean(false);
    private final AtomicReference<HttpURLConnection> activeConnection = new AtomicReference<>(null);

    @PluginMethod
    public void getAppVersion(PluginCall call) {
        try {
            Context ctx = getContext();
            PackageInfo info = ctx.getPackageManager().getPackageInfo(ctx.getPackageName(), 0);
            JSObject ret = new JSObject();
            ret.put("versionName", info.versionName != null ? info.versionName : "2.1.0");
            long code = Build.VERSION.SDK_INT >= Build.VERSION_CODES.P
                    ? info.getLongVersionCode()
                    : info.versionCode;
            ret.put("versionCode", code);
            call.resolve(ret);
        } catch (Exception e) {
            call.reject("无法读取应用版本号：" + e.getMessage());
        }
    }

    @PluginMethod
    public void openExternalUrl(PluginCall call) {
        String raw = call.getString("url", "");
        String url = raw != null ? raw.trim() : "";
        if (!url.startsWith("https://") && !url.startsWith("http://")) {
            call.reject("无效的链接地址");
            return;
        }
        try {
            Intent intent = new Intent(Intent.ACTION_VIEW, Uri.parse(url));
            intent.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK);
            getContext().startActivity(intent);
            call.resolve();
        } catch (Exception e) {
            call.reject("无法打开链接：" + e.getMessage());
        }
    }

    @PluginMethod
    public void cancelDownload(PluginCall call) {
        cancelled.set(true);
        HttpURLConnection conn = activeConnection.getAndSet(null);
        if (conn != null) {
            Thread abortThread = new Thread(() -> {
                try {
                    conn.disconnect();
                } catch (Throwable ignored) {
                    // ignore
                }
            });
            abortThread.setDaemon(true);
            abortThread.start();
        }
        call.resolve();
    }

    @PluginMethod
    public void downloadApk(PluginCall call) {
        String rawUrl = call.getString("url", "");
        String rawName = call.getString("fileName", "TheOther-Android.apk");
        String trimmedUrl = rawUrl != null ? rawUrl.trim() : "";
        if (!trimmedUrl.startsWith("https://") && !trimmedUrl.startsWith("http://")) {
            call.reject("无效的下载地址，必须以 http:// 或 https:// 开头");
            return;
        }
        if (!downloading.compareAndSet(false, true)) {
            call.reject("已有下载任务正在进行");
            return;
        }
        cancelled.set(false);

        String sanitized = (rawName == null ? "TheOther-Android.apk" : rawName)
                .replaceAll("[^a-zA-Z0-9._-]", "_");
        if (!sanitized.toLowerCase(Locale.US).endsWith(".apk")) {
            sanitized = sanitized + ".apk";
        }
        final String safeName = sanitized;
        final String downloadUrl = trimmedUrl;

        Thread worker = new Thread(() -> {
            HttpURLConnection conn = null;
            File partFile = null;
            try {
                File updatesDir = new File(getContext().getCacheDir(), "updates");
                if (!updatesDir.exists() && !updatesDir.mkdirs()) {
                    throw new IOException("无法创建更新缓存目录");
                }
                // Clean stale cached files
                File[] existing = updatesDir.listFiles();
                if (existing != null) {
                    for (File f : existing) {
                        //noinspection ResultOfMethodCallIgnored
                        f.delete();
                    }
                }

                File finalFile = new File(updatesDir, safeName);
                partFile = new File(updatesDir, safeName + ".part");

                conn = openWithRedirects(downloadUrl, MAX_REDIRECT_HOPS);
                activeConnection.set(conn);
                int status = conn.getResponseCode();
                if (status < 200 || status >= 300) {
                    throw new IOException(formatHttpError(status));
                }

                String contentType = conn.getContentType();
                if (contentType != null && contentType.toLowerCase(Locale.US).contains("text/html")) {
                    throw new IOException("下载源返回了网页而非 APK 安装包，请检查自定义代理地址或更换节点");
                }

                long total = getContentLengthCompat(conn);
                long downloaded = 0;
                long lastEmit = 0;

                emitProgress(0, 0, Math.max(0, total));

                try (InputStream in = new BufferedInputStream(conn.getInputStream());
                     FileOutputStream out = new FileOutputStream(partFile)) {
                    byte[] buf = new byte[16384];
                    int read;
                    while ((read = in.read(buf)) != -1) {
                        if (cancelled.get()) {
                            throw new IOException("DOWNLOAD_CANCELLED");
                        }
                        out.write(buf, 0, read);
                        downloaded += read;
                        long now = System.currentTimeMillis();
                        if (now - lastEmit >= 120) {
                            lastEmit = now;
                            int pct = total > 0 ? (int) Math.min(99, (downloaded * 100L) / total) : -1;
                            emitProgress(pct, downloaded, Math.max(0, total));
                        }
                    }
                    out.flush();
                }

                if (cancelled.get()) {
                    throw new IOException("DOWNLOAD_CANCELLED");
                }

                if (downloaded < 1024 || !hasZipMagic(partFile)) {
                    throw new IOException("下载的文件不是有效的 APK 安装包，请更换代理节点或前往 GitHub 手动下载");
                }

                if (finalFile.exists()) {
                    //noinspection ResultOfMethodCallIgnored
                    finalFile.delete();
                }
                if (!partFile.renameTo(finalFile)) {
                    throw new IOException("保存安装包失败");
                }

                emitProgress(100, downloaded, total > 0 ? total : downloaded);

                boolean canInstall = Build.VERSION.SDK_INT < Build.VERSION_CODES.O
                        || getContext().getPackageManager().canRequestPackageInstalls();

                JSObject res = new JSObject();
                res.put("filePath", finalFile.getAbsolutePath());
                res.put("fileName", safeName);
                res.put("size", downloaded);
                res.put("canInstall", canInstall);
                call.resolve(res);
            } catch (Exception e) {
                if (partFile != null && partFile.exists()) {
                    //noinspection ResultOfMethodCallIgnored
                    partFile.delete();
                }
                if (cancelled.get() || "DOWNLOAD_CANCELLED".equals(e.getMessage())) {
                    call.reject("已取消下载", "CANCELLED");
                } else {
                    call.reject("下载失败：" + describeDownloadError(e));
                }
            } finally {
                activeConnection.set(null);
                if (conn != null) {
                    try {
                        conn.disconnect();
                    } catch (Throwable ignored) {
                        // ignore
                    }
                }
                downloading.set(false);
            }
        });
        worker.setDaemon(true);
        worker.start();
    }

    @PluginMethod
    public void installApk(PluginCall call) {
        String filePath = call.getString("filePath", "");
        if (filePath == null || filePath.isEmpty()) {
            call.reject("缺少安装包路径");
            return;
        }
        try {
            Context ctx = getContext();
            File updatesDir = new File(ctx.getCacheDir(), "updates").getCanonicalFile();
            File apkFile = new File(filePath).getCanonicalFile();
            if (!apkFile.getPath().startsWith(updatesDir.getPath() + File.separator) || !apkFile.exists()) {
                call.reject("安装包不存在或已失效，请重新下载");
                return;
            }

            if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O
                    && !ctx.getPackageManager().canRequestPackageInstalls()) {
                Intent permIntent = new Intent(
                        Settings.ACTION_MANAGE_UNKNOWN_APP_SOURCES,
                        Uri.parse("package:" + ctx.getPackageName())
                );
                permIntent.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK);
                ctx.startActivity(permIntent);
                JSObject ret = new JSObject();
                ret.put("status", "need_permission");
                call.resolve(ret);
                return;
            }

            Uri contentUri = FileProvider.getUriForFile(
                    ctx,
                    ctx.getPackageName() + ".fileprovider",
                    apkFile
            );
            Intent installIntent = new Intent(Intent.ACTION_VIEW);
            installIntent.setDataAndType(contentUri, "application/vnd.android.package-archive");
            installIntent.addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION);
            installIntent.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK);
            ctx.startActivity(installIntent);

            JSObject ret = new JSObject();
            ret.put("status", "installing");
            call.resolve(ret);
        } catch (Exception e) {
            call.reject("无法拉起系统安装器：" + e.getMessage());
        }
    }

    private void emitProgress(int percent, long downloaded, long total) {
        JSObject data = new JSObject();
        data.put("percent", percent);
        data.put("downloaded", downloaded);
        data.put("total", total);
        notifyListeners("downloadProgress", data);
    }

    private HttpURLConnection openWithRedirects(String startUrl, int maxHops) throws IOException {
        String current = sanitizeUrlString(startUrl);
        for (int hop = 0; hop <= maxHops; hop++) {
            if (cancelled.get()) {
                throw new IOException("DOWNLOAD_CANCELLED");
            }
            URL url = new URL(current);
            String protocol = url.getProtocol() != null ? url.getProtocol().toLowerCase(Locale.US) : "";
            if (!"https".equals(protocol) && !"http".equals(protocol)) {
                throw new IOException("不支持的下载协议：" + protocol);
            }

            HttpURLConnection conn = (HttpURLConnection) url.openConnection();
            activeConnection.set(conn);
            conn.setInstanceFollowRedirects(false);
            conn.setConnectTimeout(CONNECT_TIMEOUT_MS);
            conn.setReadTimeout(READ_TIMEOUT_MS);
            conn.setRequestProperty("User-Agent", USER_AGENT);
            conn.setRequestProperty("Accept", "application/octet-stream, */*");
            conn.setRequestProperty("Accept-Encoding", "identity");

            int code = conn.getResponseCode();
            if (code == HttpURLConnection.HTTP_MOVED_PERM
                    || code == HttpURLConnection.HTTP_MOVED_TEMP
                    || code == HttpURLConnection.HTTP_SEE_OTHER
                    || code == 307
                    || code == 308) {
                String loc = conn.getHeaderField("Location");
                conn.disconnect();
                activeConnection.set(null);
                if (loc == null || loc.trim().isEmpty()) {
                    throw new IOException("重定向缺少目标地址");
                }
                String resolvedLoc = sanitizeUrlString(loc);
                URL nextUrl = new URL(url, resolvedLoc);
                current = nextUrl.toString();
                continue;
            }
            return conn;
        }
        throw new IOException("下载重定向次数过多，请检查代理地址是否循环跳转");
    }

    private String sanitizeUrlString(String raw) {
        return raw.trim().replace(" ", "%20");
    }

    private long getContentLengthCompat(HttpURLConnection conn) {
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.N) {
            return conn.getContentLengthLong();
        }
        String header = conn.getHeaderField("Content-Length");
        if (header != null && !header.trim().isEmpty()) {
            try {
                return Long.parseLong(header.trim());
            } catch (NumberFormatException ignored) {
                // fall through
            }
        }
        return conn.getContentLength();
    }

    private String formatHttpError(int status) {
        switch (status) {
            case 403:
                return "下载被拒绝 (HTTP 403)，当前代理或源站可能限制访问，请更换代理或手动下载";
            case 404:
                return "未找到安装包文件 (HTTP 404)，请检查代理地址格式或前往 GitHub 手动下载";
            case 429:
                return "请求过于频繁 (HTTP 429)，请稍后重试或更换加速代理";
            case 502:
            case 503:
            case 504:
                return "代理或下载源暂时不可用 (HTTP " + status + ")，请更换代理节点或稍后重试";
            default:
                return "服务器返回 HTTP " + status;
        }
    }

    private String describeDownloadError(Exception e) {
        if (e instanceof MalformedURLException) {
            return "下载地址格式无效，请检查自定义代理地址配置";
        }
        if (e instanceof UnknownHostException) {
            return "无法解析下载域名，请检查网络连接或代理地址拼写";
        }
        if (e instanceof SocketTimeoutException) {
            return "连接或下载超时，当前节点响应过慢，请更换加速代理或重试";
        }
        if (e instanceof ConnectException) {
            return "无法连接到下载服务器，请检查网络或代理节点是否可用";
        }
        if (e instanceof SSLException) {
            return "安全连接 (TLS/SSL) 失败，代理证书可能异常或网络受限";
        }
        String msg = e.getMessage();
        return (msg != null && !msg.trim().isEmpty()) ? msg : "网络异常";
    }

    private boolean hasZipMagic(File file) {
        try (FileInputStream fis = new FileInputStream(file)) {
            int b0 = fis.read();
            int b1 = fis.read();
            return b0 == 0x50 && b1 == 0x4B;
        } catch (IOException e) {
            return false;
        }
    }
}
