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
import java.net.HttpURLConnection;
import java.net.URL;
import java.util.concurrent.atomic.AtomicBoolean;

@CapacitorPlugin(name = "AppUpdater")
public class AppUpdaterPlugin extends Plugin {
    private final AtomicBoolean downloading = new AtomicBoolean(false);
    private final AtomicBoolean cancelled = new AtomicBoolean(false);

    @PluginMethod
    public void getAppVersion(PluginCall call) {
        try {
            Context ctx = getContext();
            PackageInfo info = ctx.getPackageManager().getPackageInfo(ctx.getPackageName(), 0);
            JSObject ret = new JSObject();
            ret.put("versionName", info.versionName != null ? info.versionName : "2.0.2");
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
        String url = call.getString("url", "");
        if (url == null || (!url.startsWith("https://") && !url.startsWith("http://"))) {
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
        call.resolve();
    }

    @PluginMethod
    public void downloadApk(PluginCall call) {
        String rawUrl = call.getString("url", "");
        String rawName = call.getString("fileName", "TheOther-Android.apk");
        if (rawUrl == null || (!rawUrl.startsWith("https://") && !rawUrl.startsWith("http://"))) {
            call.reject("无效的下载地址");
            return;
        }
        if (!downloading.compareAndSet(false, true)) {
            call.reject("已有下载任务正在进行");
            return;
        }
        cancelled.set(false);

        String sanitized = (rawName == null ? "TheOther-Android.apk" : rawName)
                .replaceAll("[^a-zA-Z0-9._-]", "_");
        if (!sanitized.toLowerCase().endsWith(".apk")) {
            sanitized = sanitized + ".apk";
        }
        final String safeName = sanitized;
        final String downloadUrl = rawUrl;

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

                conn = openWithRedirects(downloadUrl, 10);
                int status = conn.getResponseCode();
                if (status < 200 || status >= 300) {
                    throw new IOException("服务器返回 HTTP " + status);
                }

                long total = conn.getContentLengthLong();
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

                if (downloaded < 1024 || !hasZipMagic(partFile)) {
                    throw new IOException("下载的文件不是有效的 APK 安装包，请重试或前往 GitHub 手动下载");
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
                String msg = e.getMessage();
                if ("DOWNLOAD_CANCELLED".equals(msg)) {
                    call.reject("已取消下载", "CANCELLED");
                } else {
                    call.reject("下载失败：" + (msg != null ? msg : "网络异常"));
                }
            } finally {
                if (conn != null) conn.disconnect();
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
            if (!apkFile.getPath().startsWith(updatesDir.getPath()) || !apkFile.exists()) {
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
        String current = startUrl;
        for (int hop = 0; hop <= maxHops; hop++) {
            URL url = new URL(current);
            HttpURLConnection conn = (HttpURLConnection) url.openConnection();
            conn.setInstanceFollowRedirects(false);
            conn.setConnectTimeout(20000);
            conn.setReadTimeout(30000);
            conn.setRequestProperty("User-Agent", "TheOther-Android-Updater");
            conn.setRequestProperty("Accept", "application/octet-stream, */*");
            int code = conn.getResponseCode();
            if (code == HttpURLConnection.HTTP_MOVED_PERM
                    || code == HttpURLConnection.HTTP_MOVED_TEMP
                    || code == HttpURLConnection.HTTP_SEE_OTHER
                    || code == 307
                    || code == 308) {
                String loc = conn.getHeaderField("Location");
                conn.disconnect();
                if (loc == null || loc.isEmpty()) {
                    throw new IOException("重定向缺少目标地址");
                }
                current = new URL(url, loc).toString();
                continue;
            }
            return conn;
        }
        throw new IOException("下载重定向次数过多");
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
