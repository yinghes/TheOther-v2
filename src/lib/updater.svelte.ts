import { registerPlugin } from '@capacitor/core';
import { api, isCapacitorNative, isTauri } from './api';
import { app } from './store.svelte';

export const GITHUB_OWNER = 'yinghes';
export const GITHUB_REPO = 'TheOther-v2';
export const REPO_URL = `https://github.com/${GITHUB_OWNER}/${GITHUB_REPO}`;
export const RELEASES_URL = `${REPO_URL}/releases`;

const LATEST_RELEASE_API = `https://api.github.com/repos/${GITHUB_OWNER}/${GITHUB_REPO}/releases/latest`;
const LIST_RELEASES_API = `https://api.github.com/repos/${GITHUB_OWNER}/${GITHUB_REPO}/releases?per_page=1`;

const KEY_AUTO_CHECK = 'theother_updater_auto_check';
const KEY_SKIPPED_VER = 'theother_updater_skipped_version';
const KEY_LAST_CHECK = 'theother_updater_last_check';
const KEY_PROXY_PREFIX = 'theother_updater_proxy_prefix';
const AUTO_CHECK_INTERVAL_MS = 6 * 60 * 60 * 1000; // 6 hours

interface AppUpdaterNative {
  getAppVersion(): Promise<{ versionName: string; versionCode: number }>;
  openExternalUrl(opts: { url: string }): Promise<void>;
  downloadApk(opts: { url: string; fileName: string }): Promise<{
    filePath: string;
    fileName: string;
    size: number;
    canInstall: boolean;
  }>;
  cancelDownload(): Promise<void>;
  installApk(opts: { filePath: string }): Promise<{ status: 'installing' | 'need_permission' }>;
  addListener(
    eventName: 'downloadProgress',
    listenerFunc: (data: { percent: number; downloaded: number; total: number }) => void
  ): Promise<{ remove: () => Promise<void> }>;
}

const AndroidUpdater = registerPlugin<AppUpdaterNative>('AppUpdater');

export interface GitHubAsset {
  name: string;
  size: number;
  browser_download_url: string;
}

interface GitHubRelease {
  tag_name: string;
  name?: string;
  body?: string;
  html_url: string;
  published_at?: string;
  prerelease?: boolean;
  assets?: GitHubAsset[];
}

export interface ReleaseAsset {
  name: string;
  url: string;
  size: number;
}

export interface ReleaseInfo {
  version: string;
  tagName: string;
  title: string;
  notes: string;
  publishedAt: string | null;
  htmlUrl: string;
  prerelease: boolean;
  asset: ReleaseAsset | null;
  allPlatformAssets?: ReleaseAsset[];
}

export type InstallMode = 'portable' | 'installed' | 'android' | 'web';

export type UpdateStatus =
  | 'idle'
  | 'checking'
  | 'up-to-date'
  | 'available'
  | 'downloading'
  | 'ready'
  | 'installing'
  | 'error';

export function normalizeVersion(raw: string): string {
  return raw.trim().replace(/^v/i, '');
}

/** Returns > 0 if a > b, < 0 if a < b, 0 if equal. */
export function compareVersions(a: string, b: string): number {
  const cleanA = normalizeVersion(a);
  const cleanB = normalizeVersion(b);
  const [baseA, preA] = cleanA.split('-', 2);
  const [baseB, preB] = cleanB.split('-', 2);
  const partsA = baseA.split('.').map((n) => parseInt(n, 10) || 0);
  const partsB = baseB.split('.').map((n) => parseInt(n, 10) || 0);
  const len = Math.max(partsA.length, partsB.length, 3);
  for (let i = 0; i < len; i++) {
    const diff = (partsA[i] ?? 0) - (partsB[i] ?? 0);
    if (diff !== 0) return diff;
  }
  if (preA && !preB) return -1;
  if (!preA && preB) return 1;
  if (preA && preB) return preA.localeCompare(preB);
  return 0;
}

export function formatBytes(bytes: number): string {
  if (!bytes || bytes <= 0) return '';
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(2)} MB`;
}

export function normalizeProxyPrefix(raw: string): string {
  const trimmed = raw.trim();
  if (!trimmed) return '';
  const withoutProto = trimmed.replace(/^https?:\/\//i, '').replace(/^\/+/, '');
  if (!withoutProto) return '';
  const withProto = /^https?:\/\//i.test(trimmed) ? trimmed : `https://${withoutProto}`;
  return `${withProto.replace(/\/+$/, '')}/`;
}

/**
 * Wraps GitHub release download URLs with a user-configured mirror/proxy prefix.
 * Leaves non-GitHub URLs untouched and avoids double-wrapping if already prefixed.
 */
export function applyDownloadProxy(url: string, prefix: string): string {
  const norm = normalizeProxyPrefix(prefix);
  if (!norm) return url;
  if (url.startsWith(norm)) return url;
  const isGithubDownload =
    /^https:\/\/github\.com\//i.test(url) ||
    /^https:\/\/objects\.githubusercontent\.com\//i.test(url) ||
    /^https:\/\/release-assets\.githubusercontent\.com\//i.test(url);
  if (!isGithubDownload) return url;
  return `${norm}${url}`;
}

function readStorage(key: string): string | null {
  try {
    return localStorage.getItem(key);
  } catch {
    return null;
  }
}

function writeStorage(key: string, val: string | null) {
  try {
    if (val === null) localStorage.removeItem(key);
    else localStorage.setItem(key, val);
  } catch {
    // ignore
  }
}

function detectInitialInstallMode(): InstallMode {
  if (isCapacitorNative()) return 'android';
  if (isTauri()) return 'portable';
  return 'web';
}

function isSetupExeName(lower: string): boolean {
  return lower.endsWith('.exe') && (lower.includes('setup') || lower.includes('installer'));
}

function isPortableExeName(lower: string): boolean {
  return (
    lower.endsWith('.exe') &&
    !lower.includes('setup') &&
    !lower.includes('installer') &&
    !lower.includes('arm')
  );
}

export function pickAssetForPlatform(
  assets: GitHubAsset[] | undefined,
  installMode: InstallMode = detectInitialInstallMode(),
  preferMobileWeb = false
): ReleaseAsset | null {
  if (!assets?.length) return null;
  const pick = (pred: (lower: string) => boolean) =>
    assets.find((a) => pred(a.name.toLowerCase()));

  let chosen: GitHubAsset | undefined;
  if (installMode === 'android') {
    chosen =
      pick((n) => n.endsWith('.apk') && n.includes('theother')) ??
      pick((n) => n.endsWith('.apk'));
  } else if (installMode === 'installed') {
    chosen =
      pick((n) => isSetupExeName(n) && !n.includes('arm')) ??
      pick((n) => n.endsWith('.msi') && !n.includes('arm')) ??
      pick((n) => isSetupExeName(n)) ??
      pick((n) => n.endsWith('.msi')) ??
      pick((n) => n === 'theother.exe') ??
      pick((n) => isPortableExeName(n)) ??
      pick((n) => n.endsWith('.exe'));
  } else if (installMode === 'portable') {
    chosen =
      pick((n) => n === 'theother.exe') ??
      pick((n) => isPortableExeName(n)) ??
      pick((n) => n.endsWith('.exe') && !n.includes('setup') && !n.includes('installer')) ??
      pick((n) => isSetupExeName(n) && !n.includes('arm')) ??
      pick((n) => n.endsWith('.msi') && !n.includes('arm')) ??
      pick((n) => n.endsWith('.msi')) ??
      pick((n) => n.endsWith('.exe'));
  } else if (preferMobileWeb) {
    chosen = pick((n) => n.endsWith('.apk')) ?? assets[0];
  } else {
    chosen =
      pick((n) => n === 'theother.exe') ??
      pick((n) => n.endsWith('.exe') || n.endsWith('.msi')) ??
      assets[0];
  }

  if (!chosen) return null;
  return {
    name: chosen.name,
    url: chosen.browser_download_url,
    size: chosen.size || 0,
  };
}

function collectPlatformAssets(
  assets: GitHubAsset[] | undefined,
  installMode: InstallMode,
  preferMobileWeb: boolean
): ReleaseAsset[] {
  if (!assets?.length) return [];
  const filtered = assets.filter((a) => {
    const n = a.name.toLowerCase();
    if (installMode === 'android' || (installMode === 'web' && preferMobileWeb)) {
      return n.endsWith('.apk');
    }
    return n.endsWith('.exe') || n.endsWith('.msi');
  });
  const list = filtered.length > 0 ? filtered : assets;
  return list.map((a) => ({
    name: a.name,
    url: a.browser_download_url,
    size: a.size || 0,
  }));
}

class UpdaterStore {
  currentVersion = $state(typeof __APP_VERSION__ !== 'undefined' ? __APP_VERSION__ : '2.0.2');
  status = $state<UpdateStatus>('idle');
  latest = $state<ReleaseInfo | null>(null);
  infoMessage = $state<string | null>(null);
  errorMessage = $state<string | null>(null);

  autoCheck = $state(readStorage(KEY_AUTO_CHECK) !== '0');
  skippedVersion = $state<string | null>(readStorage(KEY_SKIPPED_VER));
  lastCheckedAt = $state<number | null>(
    readStorage(KEY_LAST_CHECK) ? Number(readStorage(KEY_LAST_CHECK)) : null
  );
  proxyPrefix = $state<string>(normalizeProxyPrefix(readStorage(KEY_PROXY_PREFIX) ?? ''));
  installMode = $state<InstallMode>(detectInitialInstallMode());
  lastDownloadUsedProxy = $state(false);

  modalOpen = $state(false);
  bannerDismissed = $state(false);

  progress = $state<{ percent: number; downloaded: number; total: number }>({
    percent: 0,
    downloaded: 0,
    total: 0,
  });
  downloadedPath = $state<string | null>(null);
  needInstallPermission = $state(false);

  private activeUnlisten: (() => void | Promise<void>) | null = null;
  private initialized = false;

  get platformLabel(): string {
    if (isCapacitorNative()) return 'Android';
    if (isTauri()) return this.installMode === 'installed' ? 'Windows 安装版' : 'Windows 便携版';
    return 'Web 预览';
  }

  get hasUpdate(): boolean {
    if (!this.latest) return false;
    return compareVersions(this.latest.version, this.currentVersion) > 0;
  }

  get alternateAssets(): ReleaseAsset[] {
    if (!this.latest?.allPlatformAssets?.length) return [];
    const primary = this.latest.asset?.name;
    return this.latest.allPlatformAssets.filter((a) => a.name !== primary);
  }

  get showUpdateBanner(): boolean {
    return (
      this.hasUpdate &&
      !this.bannerDismissed &&
      !this.modalOpen &&
      this.latest?.version !== this.skippedVersion
    );
  }

  setAutoCheck(enabled: boolean) {
    this.autoCheck = enabled;
    writeStorage(KEY_AUTO_CHECK, enabled ? '1' : '0');
  }

  setProxyPrefix(raw: string) {
    const normalized = normalizeProxyPrefix(raw);
    this.proxyPrefix = normalized;
    writeStorage(KEY_PROXY_PREFIX, normalized || null);
  }

  private async syncInstallMode() {
    if (isCapacitorNative()) {
      this.installMode = 'android';
    } else if (isTauri()) {
      this.installMode = await api.getInstallMode();
    } else {
      this.installMode = 'web';
    }
  }

  async initAutoCheck() {
    if (this.initialized) return;
    this.initialized = true;

    await this.syncInstallMode();

    if (isCapacitorNative()) {
      try {
        const info = await AndroidUpdater.getAppVersion();
        if (info.versionName) this.currentVersion = normalizeVersion(info.versionName);
      } catch {
        // fallback to build-time __APP_VERSION__
      }
    }

    if (!this.autoCheck) return;
    const now = Date.now();
    if (this.lastCheckedAt && now - this.lastCheckedAt < AUTO_CHECK_INTERVAL_MS) {
      return;
    }
    // Wait briefly so initial UI renders instantaneously before network call
    setTimeout(() => {
      this.checkForUpdate(true);
    }, 2500);
  }

  async openExternalUrl(url: string) {
    try {
      if (isTauri()) {
        const { invoke } = await import('@tauri-apps/api/core');
        await invoke('open_external_url', { url });
        return;
      }
      if (isCapacitorNative()) {
        await AndroidUpdater.openExternalUrl({ url });
        return;
      }
      window.open(url, '_blank', 'noopener,noreferrer');
    } catch (e) {
      app.showToast(`无法打开链接：${String(e)}`, false, 'error');
    }
  }

  async openRepoPage() {
    await this.openExternalUrl(REPO_URL);
  }

  async openReleasesPage() {
    await this.openExternalUrl(this.latest?.htmlUrl || RELEASES_URL);
  }

  async checkForUpdate(silent = false) {
    if (this.status === 'checking' || this.status === 'downloading') return;
    this.status = 'checking';
    this.errorMessage = null;
    this.infoMessage = null;

    await this.syncInstallMode();

    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 12000);

    try {
      const headers = { Accept: 'application/vnd.github+json' };
      const resp = await fetch(LATEST_RELEASE_API, { headers, signal: controller.signal });
      let rel: GitHubRelease | null = null;

      if (resp.status === 404) {
        // Repo may only have pre-releases or no release published yet
        const listResp = await fetch(LIST_RELEASES_API, { headers, signal: controller.signal });
        if (listResp.ok) {
          const list = (await listResp.json()) as GitHubRelease[];
          rel = list[0] ?? null;
        }
        if (!rel) {
          const now = Date.now();
          this.lastCheckedAt = now;
          writeStorage(KEY_LAST_CHECK, String(now));
          this.latest = null;
          this.status = 'up-to-date';
          this.infoMessage = '仓库尚未发布新版本，当前已是最新';
          if (!silent) app.showToast(`当前已是最新版本 (v${this.currentVersion})`, false, 'success');
          return;
        }
      } else if (resp.status === 403) {
        throw new Error('GitHub API 请求频率受限，请稍后再试或前往 GitHub 发布页查看');
      } else if (!resp.ok) {
        throw new Error(`GitHub 接口返回异常 (HTTP ${resp.status})`);
      } else {
        rel = (await resp.json()) as GitHubRelease;
      }

      const now = Date.now();
      this.lastCheckedAt = now;
      writeStorage(KEY_LAST_CHECK, String(now));

      const remoteVersion = normalizeVersion(rel.tag_name || rel.name || '');
      if (!remoteVersion) {
        throw new Error('无法解析远程版本号');
      }

      const info: ReleaseInfo = {
        version: remoteVersion,
        tagName: rel.tag_name,
        title: rel.name?.trim() || rel.tag_name,
        notes: (rel.body ?? '').trim(),
        publishedAt: rel.published_at ?? null,
        htmlUrl: rel.html_url || RELEASES_URL,
        prerelease: Boolean(rel.prerelease),
        asset: pickAssetForPlatform(rel.assets, this.installMode, app.isMobile),
        allPlatformAssets: collectPlatformAssets(rel.assets, this.installMode, app.isMobile),
      };
      this.latest = info;

      if (compareVersions(remoteVersion, this.currentVersion) > 0) {
        this.status = 'available';
        this.downloadedPath = null;
        this.needInstallPermission = false;
        if (!silent) {
          this.bannerDismissed = false;
          this.modalOpen = true;
        } else if (this.skippedVersion !== remoteVersion) {
          this.bannerDismissed = false;
        }
      } else {
        this.status = 'up-to-date';
        this.infoMessage = `当前 v${this.currentVersion} 已是最新版本`;
        if (!silent) {
          app.showToast(`当前已是最新版本 (v${this.currentVersion})`, false, 'success');
        }
      }
    } catch (e) {
      const msg =
        e instanceof Error && e.name === 'AbortError'
          ? '连接 GitHub 超时，请检查网络或代理设置'
          : e instanceof Error
            ? e.message
            : String(e);
      if (silent) {
        // Never bother the user on background startup check failure
        this.status = 'idle';
      } else {
        this.status = 'error';
        this.errorMessage = msg;
        app.showToast(msg, false, 'error');
      }
    } finally {
      clearTimeout(timer);
    }
  }

  private async cleanupListener() {
    if (this.activeUnlisten) {
      try {
        await this.activeUnlisten();
      } catch {
        // ignore
      }
      this.activeUnlisten = null;
    }
  }

  async startDownloadAndInstall(options?: { bypassProxy?: boolean; asset?: ReleaseAsset }) {
    const info = this.latest;
    if (!info) return;
    const targetAsset = options?.asset ?? info.asset;
    if (!targetAsset) {
      await this.openReleasesPage();
      return;
    }

    // If Android already downloaded this APK and only needed permission, install immediately
    if (isCapacitorNative() && this.downloadedPath && !options?.asset && !options?.bypassProxy) {
      await this.installDownloadedApk();
      return;
    }

    const downloadUrl = options?.bypassProxy
      ? targetAsset.url
      : applyDownloadProxy(targetAsset.url, this.proxyPrefix);
    this.lastDownloadUsedProxy = downloadUrl !== targetAsset.url;

    if (!isCapacitorNative() && !isTauri()) {
      await this.openExternalUrl(downloadUrl);
      return;
    }

    this.status = 'downloading';
    this.errorMessage = null;
    this.needInstallPermission = false;
    this.progress = { percent: 0, downloaded: 0, total: targetAsset.size };

    try {
      if (isCapacitorNative()) {
        const handle = await AndroidUpdater.addListener('downloadProgress', (p) => {
          this.progress = {
            percent: p.percent,
            downloaded: p.downloaded,
            total: p.total || targetAsset.size || 0,
          };
        });
        this.activeUnlisten = () => handle.remove();

        const res = await AndroidUpdater.downloadApk({
          url: downloadUrl,
          fileName: targetAsset.name,
        });
        await this.cleanupListener();
        this.downloadedPath = res.filePath;
        this.status = 'ready';
        await this.installDownloadedApk();
      } else if (isTauri()) {
        const { invoke } = await import('@tauri-apps/api/core');
        const { listen } = await import('@tauri-apps/api/event');
        const unlisten = await listen<{ percent: number; downloaded: number; total: number }>(
          'updater:progress',
          (ev) => {
            this.progress = {
              percent: ev.payload.percent,
              downloaded: ev.payload.downloaded,
              total: ev.payload.total || targetAsset.size || 0,
            };
          }
        );
        this.activeUnlisten = unlisten;

        const outcome = await invoke<{ status: string; path: string }>('download_and_install_update', {
          url: downloadUrl,
          fileName: targetAsset.name,
        });
        await this.cleanupListener();

        if (outcome.status === 'restarting') {
          this.status = 'installing';
          this.infoMessage = '更新包校验通过，正在自动重启到新版本...';
          app.showToast('更新已完成，正在重启 The Other...', false, 'success');
        } else if (outcome.status === 'installer_opened') {
          this.status = 'ready';
          this.infoMessage = '已启动安装向导，请按提示完成升级';
          app.showToast('已启动安装向导', false, 'success');
        } else {
          this.status = 'ready';
          this.infoMessage = `当前目录受系统保护，已将新版本保存至：${outcome.path}`;
          app.showToast('已下载至导出目录并为你打开文件夹', false, 'success');
        }
      }
    } catch (e) {
      await this.cleanupListener();
      const raw = e instanceof Error ? e.message : String(e);
      if (raw.includes('CANCELLED') || raw.includes('已取消')) {
        this.status = 'available';
        this.infoMessage = '已取消下载';
      } else {
        this.status = 'error';
        this.errorMessage = raw;
        app.showToast(raw, false, 'error');
      }
    }
  }

  async retryDirectDownload() {
    this.downloadedPath = null;
    await this.startDownloadAndInstall({ bypassProxy: true });
  }

  async installDownloadedApk() {
    if (!isCapacitorNative() || !this.downloadedPath) return;
    try {
      const res = await AndroidUpdater.installApk({ filePath: this.downloadedPath });
      if (res.status === 'need_permission') {
        this.needInstallPermission = true;
        this.status = 'ready';
        app.showToast('请开启「允许来自此来源的应用」后返回点击安装', false, 'default');
      } else {
        this.needInstallPermission = false;
        this.status = 'ready';
        app.showToast('已拉起系统安装器，请确认升级', false, 'success');
      }
    } catch (e) {
      const msg = e instanceof Error ? e.message : String(e);
      this.status = 'error';
      this.errorMessage = msg;
      app.showToast(msg, false, 'error');
    }
  }

  async cancelDownload() {
    try {
      if (isCapacitorNative()) {
        await AndroidUpdater.cancelDownload();
      } else if (isTauri()) {
        const { invoke } = await import('@tauri-apps/api/core');
        await invoke('cancel_update_download');
      }
    } catch {
      // ignore
    }
  }

  skipLatestVersion() {
    if (this.latest) {
      this.skippedVersion = this.latest.version;
      writeStorage(KEY_SKIPPED_VER, this.latest.version);
    }
    this.bannerDismissed = true;
    this.modalOpen = false;
  }
}

export const updater = new UpdaterStore();
