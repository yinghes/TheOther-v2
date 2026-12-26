import { describe, expect, it, vi } from 'vitest';

vi.hoisted(() => {
  // Allow importing updater.svelte.ts directly in Node Vitest without compiling Svelte runes.
  const g = globalThis as Record<string, unknown>;
  if (typeof g.$state !== 'function') {
    g.$state = <T>(v: T): T => v;
  }
});

vi.mock('../store.svelte', () => ({
  app: {
    isMobile: false,
    showToast: vi.fn(),
  },
}));

import {
  applyDownloadProxy,
  compareVersions,
  formatBytes,
  normalizeProxyPrefix,
  normalizeVersion,
  pickAssetForPlatform,
  type GitHubAsset,
} from '../updater.svelte';

describe('normalizeVersion', () => {
  it('strips leading v/V and trims surrounding whitespace', () => {
    expect(normalizeVersion('v2.1.0')).toBe('2.1.0');
    expect(normalizeVersion('V2.1.0')).toBe('2.1.0');
    expect(normalizeVersion('  v2.1.0-beta.1  ')).toBe('2.1.0-beta.1');
    expect(normalizeVersion('2.0.2')).toBe('2.0.2');
    expect(normalizeVersion('   ')).toBe('');
  });
});

describe('compareVersions', () => {
  it('treats equivalent versions with or without v prefix and trailing zero patch as equal', () => {
    expect(compareVersions('2.1.0', 'v2.1.0')).toBe(0);
    expect(compareVersions('V2.1.0', '2.1.0')).toBe(0);
    expect(compareVersions('2.1', '2.1.0')).toBe(0);
    expect(compareVersions('2.1.0-rc.1', 'v2.1.0-rc.1')).toBe(0);
  });

  it('orders multi-digit major, minor, and patch numbers numerically rather than lexically', () => {
    expect(compareVersions('2.0.10', '2.0.2')).toBeGreaterThan(0);
    expect(compareVersions('2.0.2', '2.0.10')).toBeLessThan(0);
    expect(compareVersions('2.10.0', '2.2.9')).toBeGreaterThan(0);
    expect(compareVersions('10.0.0', '2.9.9')).toBeGreaterThan(0);
    expect(compareVersions('2.1.0', '2.0.99')).toBeGreaterThan(0);
  });

  it('orders prereleases below matching stable releases and compares prerelease tags', () => {
    expect(compareVersions('2.1.0', '2.1.0-beta.1')).toBeGreaterThan(0);
    expect(compareVersions('2.1.0-rc.1', '2.1.0')).toBeLessThan(0);
    expect(compareVersions('2.1.0-alpha.1', '2.1.0-beta.1')).toBeLessThan(0);
    expect(compareVersions('2.1.0-rc.1', '2.1.0-beta.2')).toBeGreaterThan(0);
    expect(compareVersions('2.2.0-alpha.1', '2.1.0')).toBeGreaterThan(0);
  });
});

describe('formatBytes', () => {
  it('returns empty string for zero or negative byte counts', () => {
    expect(formatBytes(0)).toBe('');
    expect(formatBytes(-1024)).toBe('');
  });

  it('formats B, KB, and MB ranges accurately', () => {
    expect(formatBytes(1)).toBe('1 B');
    expect(formatBytes(512)).toBe('512 B');
    expect(formatBytes(1023)).toBe('1023 B');
    expect(formatBytes(1024)).toBe('1.0 KB');
    expect(formatBytes(1536)).toBe('1.5 KB');
    expect(formatBytes(1024 * 1024)).toBe('1.00 MB');
    expect(formatBytes(9584128)).toBe('9.14 MB');
  });
});

describe('normalizeProxyPrefix & applyDownloadProxy', () => {
  const ghReleaseUrl =
    'https://github.com/yinghes/TheOther-v2/releases/download/v2.1.0/TheOther.exe';
  const ghObjectsUrl =
    'https://objects.githubusercontent.com/github-production-release-asset-2e65be/asset.apk';
  const ghReleaseAssetsUrl =
    'https://release-assets.githubusercontent.com/github-production-release-asset/TheOther.exe';

  it('leaves URL untouched when proxy prefix is empty, whitespace, or protocol-only', () => {
    expect(applyDownloadProxy(ghReleaseUrl, '')).toBe(ghReleaseUrl);
    expect(applyDownloadProxy(ghReleaseUrl, '   ')).toBe(ghReleaseUrl);
    expect(applyDownloadProxy(ghReleaseUrl, 'https://')).toBe(ghReleaseUrl);
    expect(normalizeProxyPrefix('   ')).toBe('');
  });

  it('auto-adds https:// and trailing slash when missing', () => {
    expect(applyDownloadProxy(ghReleaseUrl, 'ghfast.top')).toBe(
      `https://ghfast.top/${ghReleaseUrl}`
    );
    expect(applyDownloadProxy(ghReleaseUrl, 'https://ghfast.top')).toBe(
      `https://ghfast.top/${ghReleaseUrl}`
    );
    expect(applyDownloadProxy(ghReleaseUrl, 'https://mirror.example.com/gh///')).toBe(
      `https://mirror.example.com/gh/${ghReleaseUrl}`
    );
    expect(applyDownloadProxy(ghReleaseUrl, 'http://local-proxy:8080')).toBe(
      `http://local-proxy:8080/${ghReleaseUrl}`
    );
  });

  it('avoids double-wrapping an already-proxied URL', () => {
    const once = applyDownloadProxy(ghReleaseUrl, 'ghfast.top');
    const twice = applyDownloadProxy(once, 'https://ghfast.top/');
    expect(twice).toBe(once);
  });

  it('wraps GitHub and githubusercontent download hosts but leaves non-GitHub URLs untouched', () => {
    expect(applyDownloadProxy(ghObjectsUrl, 'ghfast.top')).toBe(
      `https://ghfast.top/${ghObjectsUrl}`
    );
    expect(applyDownloadProxy(ghReleaseAssetsUrl, 'ghfast.top')).toBe(
      `https://ghfast.top/${ghReleaseAssetsUrl}`
    );

    const nonGithub = 'https://cdn.example.com/downloads/TheOther.exe';
    expect(applyDownloadProxy(nonGithub, 'ghfast.top')).toBe(nonGithub);

    const githubApi = 'https://api.github.com/repos/yinghes/TheOther-v2/releases/latest';
    expect(applyDownloadProxy(githubApi, 'ghfast.top')).toBe(githubApi);

    const insecureHttp = 'http://github.com/yinghes/TheOther-v2/releases/download/v2.1.0/a.exe';
    expect(applyDownloadProxy(insecureHttp, 'ghfast.top')).toBe(insecureHttp);
  });
});

describe('pickAssetForPlatform', () => {
  const mixedAssets: GitHubAsset[] = [
    {
      name: 'TheOther-Android.apk',
      size: 3_500_000,
      browser_download_url:
        'https://github.com/yinghes/TheOther-v2/releases/download/v2.1.0/TheOther-Android.apk',
    },
    {
      name: 'TheOther_2.1.0_x64-setup.exe',
      size: 8_200_000,
      browser_download_url:
        'https://github.com/yinghes/TheOther-v2/releases/download/v2.1.0/TheOther_2.1.0_x64-setup.exe',
    },
    {
      name: 'TheOther_2.1.0_x64_en-US.msi',
      size: 8_900_000,
      browser_download_url:
        'https://github.com/yinghes/TheOther-v2/releases/download/v2.1.0/TheOther_2.1.0_x64_en-US.msi',
    },
    {
      name: 'TheOther.exe',
      size: 9_600_000,
      browser_download_url:
        'https://github.com/yinghes/TheOther-v2/releases/download/v2.1.0/TheOther.exe',
    },
  ];

  it('returns null for missing or empty asset lists', () => {
    expect(pickAssetForPlatform(undefined, 'portable')).toBeNull();
    expect(pickAssetForPlatform([], 'android')).toBeNull();
  });

  it('selects the Android APK for android install mode', () => {
    const picked = pickAssetForPlatform(mixedAssets, 'android');
    expect(picked).toEqual({
      name: 'TheOther-Android.apk',
      url: mixedAssets[0].browser_download_url,
      size: 3_500_000,
    });

    // Returns null when no APK exists in release
    const windowsOnly = mixedAssets.filter((a) => !a.name.endsWith('.apk'));
    expect(pickAssetForPlatform(windowsOnly, 'android')).toBeNull();

    // Prefers APK containing "theother" over a generic APK
    const twoApks: GitHubAsset[] = [
      { name: 'debug-universal.apk', size: 100, browser_download_url: 'https://github.com/a.apk' },
      { name: 'TheOther-v2.1.0.apk', size: 200, browser_download_url: 'https://github.com/b.apk' },
    ];
    expect(pickAssetForPlatform(twoApks, 'android')?.name).toBe('TheOther-v2.1.0.apk');
  });

  it('selects TheOther.exe for portable Windows mode with sensible fallbacks', () => {
    expect(pickAssetForPlatform(mixedAssets, 'portable')?.name).toBe('TheOther.exe');

    // Without TheOther.exe, prefers another portable exe over setup/msi
    const altPortable: GitHubAsset[] = [
      mixedAssets[1], // setup.exe
      mixedAssets[2], // .msi
      {
        name: 'TheOther-portable-x64.exe',
        size: 9_000_000,
        browser_download_url: 'https://github.com/portable.exe',
      },
    ];
    expect(pickAssetForPlatform(altPortable, 'portable')?.name).toBe('TheOther-portable-x64.exe');

    // Without any portable exe, falls back to x64 setup exe then msi
    const installersOnly = [mixedAssets[2], mixedAssets[1]];
    expect(pickAssetForPlatform(installersOnly, 'portable')?.name).toBe(
      'TheOther_2.1.0_x64-setup.exe'
    );
  });

  it('selects setup.exe then .msi for installed Windows mode', () => {
    expect(pickAssetForPlatform(mixedAssets, 'installed')?.name).toBe(
      'TheOther_2.1.0_x64-setup.exe'
    );

    // Without setup.exe, prefers non-arm .msi over portable TheOther.exe
    const msiAndPortable = [mixedAssets[0], mixedAssets[3], mixedAssets[2]];
    expect(pickAssetForPlatform(msiAndPortable, 'installed')?.name).toBe(
      'TheOther_2.1.0_x64_en-US.msi'
    );

    // Prefers x64 setup over arm64 setup
    const armAndX64: GitHubAsset[] = [
      {
        name: 'TheOther_2.1.0_arm64-setup.exe',
        size: 8_000_000,
        browser_download_url: 'https://github.com/arm64-setup.exe',
      },
      mixedAssets[1],
    ];
    expect(pickAssetForPlatform(armAndX64, 'installed')?.name).toBe(
      'TheOther_2.1.0_x64-setup.exe'
    );
  });

  it('selects desktop or mobile artifact appropriately for web mode', () => {
    expect(pickAssetForPlatform(mixedAssets, 'web', false)?.name).toBe('TheOther.exe');
    expect(pickAssetForPlatform(mixedAssets, 'web', true)?.name).toBe('TheOther-Android.apk');

    // Desktop web without TheOther.exe falls back to setup/msi
    const noPortable = [mixedAssets[0], mixedAssets[1], mixedAssets[2]];
    expect(pickAssetForPlatform(noPortable, 'web', false)?.name).toBe(
      'TheOther_2.1.0_x64-setup.exe'
    );
  });
});
