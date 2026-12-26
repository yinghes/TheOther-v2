#!/usr/bin/env node
/**
 * Atomic cross-platform version bumper and consistency checker for The Other v2.
 *
 * Usage:
 *   node scripts/bump-version.mjs <x.y.z> [--code <n>]
 *   node scripts/bump-version.mjs --check
 */

import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const SEMVER_RE = /^\d+\.\d+\.\d+$/;
const INT_RE = /^\d+$/;

const SCRIPT_DIR = path.dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = path.resolve(SCRIPT_DIR, '..');

const PATHS = {
  packageJson: path.join(REPO_ROOT, 'package.json'),
  tauriConf: path.join(REPO_ROOT, 'src-tauri', 'tauri.conf.json'),
  cargoToml: path.join(REPO_ROOT, 'src-tauri', 'Cargo.toml'),
  androidGradle: path.join(REPO_ROOT, 'android', 'app', 'build.gradle'),
};

function printUsage() {
  console.log(
    [
      'Usage:',
      '  node scripts/bump-version.mjs <x.y.z> [--code <n>]',
      '  node scripts/bump-version.mjs --check',
      '',
      'Options:',
      '  --check       Verify all 4 version manifests have identical semver (exits non-zero on mismatch)',
      '  --code <n>    Set explicit Android versionCode instead of auto-incrementing',
      '  -h, --help    Show this help message',
    ].join('\n')
  );
}

function parseArgs(argv) {
  let check = false;
  let version = null;
  let code = null;

  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    if (arg === '-h' || arg === '--help') {
      printUsage();
      process.exit(0);
    } else if (arg === '--check') {
      check = true;
    } else if (arg === '--code') {
      const next = argv[++i];
      if (!next) {
        throw new Error('Missing value for --code');
      }
      code = parsePositiveInt(next, '--code');
    } else if (arg.startsWith('--code=')) {
      code = parsePositiveInt(arg.slice('--code='.length), '--code');
    } else if (arg.startsWith('-')) {
      throw new Error(`Unknown option: ${arg}`);
    } else {
      if (version !== null) {
        throw new Error(`Unexpected extra argument: ${arg}`);
      }
      version = arg;
    }
  }

  if (check) {
    if (version !== null || code !== null) {
      throw new Error('--check cannot be combined with a version or --code');
    }
    return { mode: 'check' };
  }

  if (!version) {
    throw new Error('Missing target version <x.y.z> (or pass --check)');
  }
  if (!SEMVER_RE.test(version)) {
    throw new Error(`Invalid semver "${version}". Expected strict x.y.z (e.g. 2.1.0).`);
  }

  return { mode: 'bump', version, code };
}

function parsePositiveInt(raw, flag) {
  if (!INT_RE.test(raw) || Number(raw) < 1) {
    throw new Error(`Invalid ${flag} value "${raw}". Expected a positive integer.`);
  }
  return Number(raw);
}

function detectEol(text) {
  return text.includes('\r\n') ? '\r\n' : '\n';
}

function hasTrailingNewline(text) {
  return text.endsWith('\n');
}

function readJsonManifest(filePath) {
  const raw = fs.readFileSync(filePath, 'utf8');
  const parsed = JSON.parse(raw);
  if (typeof parsed.version !== 'string') {
    throw new Error(`Missing string "version" field in ${path.relative(REPO_ROOT, filePath)}`);
  }
  return { raw, parsed, version: parsed.version };
}

function renderJsonWithVersion(raw, parsed, nextVersion) {
  const eol = detectEol(raw);
  const trailing = hasTrailingNewline(raw);
  const updated = { ...parsed, version: nextVersion };
  let serialized = JSON.stringify(updated, null, 2);
  if (eol === '\r\n') {
    serialized = serialized.replace(/\n/g, '\r\n');
  }
  return trailing ? serialized + eol : serialized;
}

function readCargoManifest(filePath) {
  const raw = fs.readFileSync(filePath, 'utf8');
  const eol = detectEol(raw);
  const lines = raw.split(/\r?\n/);

  let inPackage = false;
  let versionLineIdx = -1;
  let version = null;

  for (let i = 0; i < lines.length; i++) {
    const line = lines[i];
    const sectionMatch = /^\s*\[([^\]]+)\]\s*(?:#.*)?$/.exec(line);
    if (sectionMatch) {
      inPackage = sectionMatch[1].trim() === 'package';
      continue;
    }
    if (inPackage) {
      const m = /^(\s*version\s*=\s*")([^"]+)(".*)$/.exec(line);
      if (m) {
        versionLineIdx = i;
        version = m[2];
        break;
      }
    }
  }

  if (versionLineIdx === -1 || version === null) {
    throw new Error(`Could not find version = "..." under [package] in ${path.relative(REPO_ROOT, filePath)}`);
  }

  return { raw, eol, lines, versionLineIdx, version };
}

function renderCargoWithVersion(info, nextVersion) {
  const nextLines = [...info.lines];
  nextLines[info.versionLineIdx] = nextLines[info.versionLineIdx].replace(
    /^(\s*version\s*=\s*")([^"]+)(".*)$/,
    `$1${nextVersion}$3`
  );
  return nextLines.join(info.eol);
}

function readAndroidGradle(filePath) {
  const raw = fs.readFileSync(filePath, 'utf8');
  const eol = detectEol(raw);
  const lines = raw.split(/\r?\n/);

  let codeIdx = -1;
  let nameIdx = -1;
  let versionCode = null;
  let versionName = null;

  for (let i = 0; i < lines.length; i++) {
    const line = lines[i];
    if (codeIdx === -1) {
      const mc = /^(\s*versionCode\s+)(\d+)(.*)$/.exec(line);
      if (mc) {
        codeIdx = i;
        versionCode = Number(mc[2]);
      }
    }
    if (nameIdx === -1) {
      const mn = /^(\s*versionName\s+")([^"]+)(".*)$/.exec(line);
      if (mn) {
        nameIdx = i;
        versionName = mn[2];
      }
    }
  }

  if (codeIdx === -1 || versionCode === null) {
    throw new Error(`Could not find versionCode in ${path.relative(REPO_ROOT, filePath)}`);
  }
  if (nameIdx === -1 || versionName === null) {
    throw new Error(`Could not find versionName in ${path.relative(REPO_ROOT, filePath)}`);
  }

  return { raw, eol, lines, codeIdx, nameIdx, versionCode, version: versionName };
}

function renderAndroidGradle(info, nextVersion, nextCode) {
  const nextLines = [...info.lines];
  nextLines[info.codeIdx] = nextLines[info.codeIdx].replace(
    /^(\s*versionCode\s+)(\d+)(.*)$/,
    `$1${nextCode}$3`
  );
  nextLines[info.nameIdx] = nextLines[info.nameIdx].replace(
    /^(\s*versionName\s+")([^"]+)(".*)$/,
    `$1${nextVersion}$3`
  );
  return nextLines.join(info.eol);
}

function writeAtomicSingle(filePath, content) {
  const tmpPath = `${filePath}.tmp.${process.pid}.${Date.now()}`;
  try {
    fs.writeFileSync(tmpPath, content, 'utf8');
    fs.renameSync(tmpPath, filePath);
  } catch (err) {
    try {
      if (fs.existsSync(tmpPath)) fs.unlinkSync(tmpPath);
    } catch {
      // ignore cleanup failure
    }
    throw err;
  }
}

function writeAllAtomically(plan) {
  const written = [];
  try {
    for (const item of plan) {
      writeAtomicSingle(item.filePath, item.nextContent);
      written.push(item);
    }
  } catch (err) {
    for (const prev of written.reverse()) {
      try {
        writeAtomicSingle(prev.filePath, prev.originalContent);
      } catch {
        // best-effort rollback
      }
    }
    throw err;
  }
}

function formatTable(headers, rows) {
  const widths = headers.map((h, i) =>
    Math.max(h.length, ...rows.map((r) => String(r[i]).length))
  );
  const sep = `+-${widths.map((w) => '-'.repeat(w)).join('-+-')}-+`;
  const renderRow = (cells) =>
    `| ${cells.map((c, i) => String(c).padEnd(widths[i])).join(' | ')} |`;

  return [sep, renderRow(headers), sep, ...rows.map(renderRow), sep].join('\n');
}

function main() {
  let opts;
  try {
    opts = parseArgs(process.argv.slice(2));
  } catch (err) {
    console.error(`Error: ${err.message}\n`);
    printUsage();
    process.exit(1);
  }

  const pkg = readJsonManifest(PATHS.packageJson);
  const tauri = readJsonManifest(PATHS.tauriConf);
  const cargo = readCargoManifest(PATHS.cargoToml);
  const gradle = readAndroidGradle(PATHS.androidGradle);

  const entries = [
    { file: 'package.json', field: 'version', version: pkg.version, display: pkg.version },
    { file: 'src-tauri/tauri.conf.json', field: 'version', version: tauri.version, display: tauri.version },
    { file: 'src-tauri/Cargo.toml', field: '[package].version', version: cargo.version, display: cargo.version },
    {
      file: 'android/app/build.gradle',
      field: 'versionName (code)',
      version: gradle.version,
      display: `${gradle.version} (code ${gradle.versionCode})`,
    },
  ];

  if (opts.mode === 'check') {
    const baseline = entries[0].version;
    const allMatch = entries.every((e) => e.version === baseline);
    const allValidSemver = entries.every((e) => SEMVER_RE.test(e.version));

    const rows = entries.map((e) => {
      const ok = e.version === baseline && SEMVER_RE.test(e.version);
      return [e.file, e.field, e.display, ok ? 'OK' : 'MISMATCH'];
    });
    console.log(formatTable(['File', 'Field', 'Current', 'Status'], rows));

    if (!allMatch || !allValidSemver) {
      if (!allValidSemver) {
        console.error('\nVersion check failed: one or more manifests do not use strict semver (x.y.z).');
      } else {
        console.error('\nVersion check failed: manifest versions are out of sync.');
      }
      process.exit(1);
    }

    console.log(`\nVersion check passed: all 4 manifests are synced at ${baseline} (Android versionCode ${gradle.versionCode}).`);
    return;
  }

  const nextVersion = opts.version;
  const nextCode = opts.code ?? gradle.versionCode + 1;

  // Prepare all 4 outputs in memory before touching disk
  const plan = [
    {
      filePath: PATHS.packageJson,
      originalContent: pkg.raw,
      nextContent: renderJsonWithVersion(pkg.raw, pkg.parsed, nextVersion),
    },
    {
      filePath: PATHS.tauriConf,
      originalContent: tauri.raw,
      nextContent: renderJsonWithVersion(tauri.raw, tauri.parsed, nextVersion),
    },
    {
      filePath: PATHS.cargoToml,
      originalContent: cargo.raw,
      nextContent: renderCargoWithVersion(cargo, nextVersion),
    },
    {
      filePath: PATHS.androidGradle,
      originalContent: gradle.raw,
      nextContent: renderAndroidGradle(gradle, nextVersion, nextCode),
    },
  ];

  writeAllAtomically(plan);

  const summaryRows = [
    ['package.json', 'version', pkg.version, nextVersion],
    ['src-tauri/tauri.conf.json', 'version', tauri.version, nextVersion],
    ['src-tauri/Cargo.toml', '[package].version', cargo.version, nextVersion],
    [
      'android/app/build.gradle',
      'versionName (code)',
      `${gradle.version} (code ${gradle.versionCode})`,
      `${nextVersion} (code ${nextCode})`,
    ],
  ];

  console.log(formatTable(['File', 'Field', 'Old', 'New'], summaryRows));
  console.log(`\nUpdated all 4 version manifests to ${nextVersion} (Android versionCode ${nextCode}).`);
}

try {
  main();
} catch (err) {
  console.error(`Error: ${err.message}`);
  process.exit(1);
}
