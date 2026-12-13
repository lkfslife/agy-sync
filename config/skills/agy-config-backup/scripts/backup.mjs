#!/usr/bin/env node
/**
 * Antigravity Configuration Snapshot Backup & Restore (`agy-config-backup`)
 *
 * Dual-mode protected-file handling:
 * - Pass `--skip-protected` inside sandboxed agents to avoid touching `config.json`
 *   and `~/.agents/.skill-lock.json` (`mode: "sandbox-safe"`).
 * - Run without `--skip-protected` in a regular user terminal for a complete
 *   backup/diff/restore (`mode: "full"`).
 */

import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const SKIP_DIRS = new Set(['node_modules', '.git']);
const EXCLUDED_DESCRIPTIONS = [
  'brain/',
  'conversations/',
  'cache/',
  'node_modules/',
  '.git/',
  'plugins/ (body excluded; plugins-manifest.json recorded instead)',
];

const NORMAL_SINGLE_FILES = [
  { logicalPath: 'gemini-config/GEMINI.md', relativeTarget: path.join('.gemini', 'config', 'GEMINI.md') },
  { logicalPath: 'gemini-config/hooks.json', relativeTarget: path.join('.gemini', 'config', 'hooks.json') },
  { logicalPath: 'gemini-config/mcp_config.json', relativeTarget: path.join('.gemini', 'config', 'mcp_config.json') },
];

const NORMAL_DIRS = [
  { logicalPrefix: 'gemini-config/skills', relativeDir: path.join('.gemini', 'config', 'skills') },
  { logicalPrefix: 'gemini-config/projects', relativeDir: path.join('.gemini', 'config', 'projects') },
];

const PROTECTED_FILES = [
  { logicalPath: 'gemini-config/config.json', relativeTarget: path.join('.gemini', 'config', 'config.json') },
  { logicalPath: 'agents/.skill-lock.json', relativeTarget: path.join('.agents', '.skill-lock.json') },
];

function toPosix(p) {
  return p.split(path.sep).join('/');
}

function sha256Buffer(buf) {
  return crypto.createHash('sha256').update(buf).digest('hex');
}

function sha256File(filePath) {
  const buf = fs.readFileSync(filePath);
  return { buf, bytes: buf.length, sha256: sha256Buffer(buf) };
}

function formatLocalTimestamp(date = new Date()) {
  const pad = (n) => String(n).padStart(2, '0');
  return (
    `${date.getFullYear()}${pad(date.getMonth() + 1)}${pad(date.getDate())}` +
    `-${pad(date.getHours())}${pad(date.getMinutes())}${pad(date.getSeconds())}`
  );
}

function sanitizeLabel(label) {
  return String(label)
    .trim()
    .replace(/[^a-zA-Z0-9._-]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 40);
}

function parseCliArgs(argv) {
  const cmd = argv[0] && !argv[0].startsWith('-') ? argv[0] : 'help';
  const positional = [];
  const opts = {
    out: null,
    home: os.homedir(),
    label: null,
    skipProtected: false,
    dryRun: false,
    apply: false,
    json: false,
  };

  for (let i = cmd === 'help' && (!argv[0] || argv[0].startsWith('-')) ? 0 : 1; i < argv.length; i += 1) {
    const arg = argv[i];
    if (arg === '--skip-protected') opts.skipProtected = true;
    else if (arg === '--dry-run') opts.dryRun = true;
    else if (arg === '--apply') opts.apply = true;
    else if (arg === '--json') opts.json = true;
    else if (arg === '--out' && i + 1 < argv.length) {
      opts.out = path.resolve(argv[++i]);
    } else if (arg.startsWith('--out=')) {
      opts.out = path.resolve(arg.slice('--out='.length));
    } else if (arg === '--home' && i + 1 < argv.length) {
      opts.home = path.resolve(argv[++i]);
    } else if (arg.startsWith('--home=')) {
      opts.home = path.resolve(arg.slice('--home='.length));
    } else if (arg === '--label' && i + 1 < argv.length) {
      opts.label = argv[++i];
    } else if (arg.startsWith('--label=')) {
      opts.label = arg.slice('--label='.length);
    } else if (!arg.startsWith('-')) {
      positional.push(arg);
    }
  }

  if (!opts.out) {
    opts.out = path.join(opts.home, '.gemini', 'backups');
  }

  return { cmd, positional, opts };
}

function walkNormalFiles(homeDir) {
  const items = [];

  for (const single of NORMAL_SINGLE_FILES) {
    const absPath = path.join(homeDir, single.relativeTarget);
    try {
      const st = fs.statSync(absPath);
      if (st.isFile()) {
        items.push({
          logicalPath: single.logicalPath,
          relativeTarget: toPosix(single.relativeTarget),
          absPath,
          protected: false,
        });
      }
    } catch {
      // missing optional file
    }
  }

  for (const dirSpec of NORMAL_DIRS) {
    const rootAbs = path.join(homeDir, dirSpec.relativeDir);
    if (!fs.existsSync(rootAbs)) continue;

    const stack = [rootAbs];
    while (stack.length > 0) {
      const current = stack.pop();
      let entries;
      try {
        entries = fs.readdirSync(current, { withFileTypes: true });
      } catch {
        continue;
      }
      for (const entry of entries) {
        if (entry.isDirectory()) {
          if (!SKIP_DIRS.has(entry.name)) {
            stack.push(path.join(current, entry.name));
          }
        } else if (entry.isFile()) {
          const absPath = path.join(current, entry.name);
          const relFromRoot = toPosix(path.relative(rootAbs, absPath));
          items.push({
            logicalPath: `${dirSpec.logicalPrefix}/${relFromRoot}`,
            relativeTarget: toPosix(path.relative(homeDir, absPath)),
            absPath,
            protected: false,
          });
        }
      }
    }
  }

  items.sort((a, b) => a.logicalPath.localeCompare(b.logicalPath));
  return items;
}

function collectPluginsManifest(homeDir) {
  const pluginsDir = path.join(homeDir, '.gemini', 'config', 'plugins');
  const plugins = [];
  if (!fs.existsSync(pluginsDir)) return plugins;

  let entries;
  try {
    entries = fs.readdirSync(pluginsDir, { withFileTypes: true });
  } catch {
    return plugins;
  }

  for (const entry of entries) {
    if (!entry.isDirectory() || SKIP_DIRS.has(entry.name)) continue;
    const dirPath = path.join(pluginsDir, entry.name);
    const pluginJsonPath = path.join(dirPath, 'plugin.json');
    let meta = {};
    try {
      if (fs.existsSync(pluginJsonPath)) {
        meta = JSON.parse(fs.readFileSync(pluginJsonPath, 'utf8'));
      }
    } catch {
      meta = {};
    }

    const hasHooks =
      fs.existsSync(path.join(dirPath, 'hooks.json')) ||
      fs.existsSync(path.join(dirPath, 'hooks', 'hooks.json'));
    const hasMcp = fs.existsSync(path.join(dirPath, 'mcp_config.json'));
    const hasRules = fs.existsSync(path.join(dirPath, 'rules'));

    plugins.push({
      dirName: entry.name,
      name: meta.name || entry.name,
      displayName: meta.displayName || meta.name || entry.name,
      version: meta.version || null,
      hasHooks,
      hasMcp,
      hasRules,
    });
  }

  plugins.sort((a, b) => a.dirName.localeCompare(b.dirName));
  return plugins;
}

function allocateSnapshotDir(outDir, label) {
  fs.mkdirSync(outDir, { recursive: true });
  const stamp = formatLocalTimestamp();
  const cleanLabel = label ? sanitizeLabel(label) : '';
  const baseName = cleanLabel ? `${stamp}_${cleanLabel}` : stamp;

  let candidateName = baseName;
  let counter = 1;
  while (fs.existsSync(path.join(outDir, candidateName))) {
    candidateName = `${baseName}-${String(counter).padStart(2, '0')}`;
    counter += 1;
  }
  const snapshotDir = path.join(outDir, candidateName);
  fs.mkdirSync(snapshotDir, { recursive: true });
  return { snapshotName: candidateName, snapshotDir };
}

function runBackup(opts) {
  const { snapshotName, snapshotDir } = allocateSnapshotDir(opts.out, opts.label);
  const filesRoot = path.join(snapshotDir, 'files');
  fs.mkdirSync(filesRoot, { recursive: true });

  const normalItems = walkNormalFiles(opts.home);
  const manifestFiles = [];
  const skippedProtected = [];
  let hadProtectedBlock = false;

  for (const item of normalItems) {
    try {
      const { buf, bytes, sha256 } = sha256File(item.absPath);
      const destPath = path.join(filesRoot, item.logicalPath);
      fs.mkdirSync(path.dirname(destPath), { recursive: true });
      fs.writeFileSync(destPath, buf);
      manifestFiles.push({
        logicalPath: item.logicalPath,
        relativeTarget: item.relativeTarget,
        bytes,
        sha256,
        protected: false,
      });
    } catch (err) {
      skippedProtected.push({
        logicalPath: item.logicalPath,
        relativeTarget: item.relativeTarget,
        reason: err?.code || err?.message || 'READ_ERROR',
      });
    }
  }

  for (const prot of PROTECTED_FILES) {
    const absPath = path.join(opts.home, prot.relativeTarget);
    const relTargetPosix = toPosix(prot.relativeTarget);

    if (opts.skipProtected) {
      hadProtectedBlock = true;
      skippedProtected.push({
        logicalPath: prot.logicalPath,
        relativeTarget: relTargetPosix,
        reason: 'skipped_by_flag',
      });
      continue;
    }

    let st = null;
    try {
      st = fs.statSync(absPath);
    } catch (err) {
      if (err?.code === 'ENOENT') {
        continue;
      }
      hadProtectedBlock = true;
      skippedProtected.push({
        logicalPath: prot.logicalPath,
        relativeTarget: relTargetPosix,
        reason: err?.code || err?.message || 'ACCESS_DENIED',
      });
      continue;
    }

    if (!st.isFile()) continue;

    try {
      const { buf, bytes, sha256 } = sha256File(absPath);
      const destPath = path.join(filesRoot, prot.logicalPath);
      fs.mkdirSync(path.dirname(destPath), { recursive: true });
      fs.writeFileSync(destPath, buf);
      manifestFiles.push({
        logicalPath: prot.logicalPath,
        relativeTarget: relTargetPosix,
        bytes,
        sha256,
        protected: true,
      });
    } catch (err) {
      hadProtectedBlock = true;
      skippedProtected.push({
        logicalPath: prot.logicalPath,
        relativeTarget: relTargetPosix,
        reason: err?.code || err?.message || 'ACCESS_DENIED',
      });
    }
  }

  manifestFiles.sort((a, b) => a.logicalPath.localeCompare(b.logicalPath));
  const plugins = collectPluginsManifest(opts.home);
  fs.writeFileSync(
    path.join(snapshotDir, 'plugins-manifest.json'),
    `${JSON.stringify({ generatedAt: new Date().toISOString(), count: plugins.length, plugins }, null, 2)}\n`,
  );

  const mode = opts.skipProtected || hadProtectedBlock ? 'sandbox-safe' : 'full';
  const manifest = {
    schemaVersion: 1,
    snapshotName,
    createdAt: new Date().toISOString(),
    hostname: os.hostname(),
    mode,
    label: opts.label || null,
    fileCount: manifestFiles.length,
    totalBytes: manifestFiles.reduce((acc, f) => acc + f.bytes, 0),
    pluginsCount: plugins.length,
    skippedProtected,
    excluded: EXCLUDED_DESCRIPTIONS,
    files: manifestFiles,
  };

  fs.writeFileSync(path.join(snapshotDir, 'manifest.json'), `${JSON.stringify(manifest, null, 2)}\n`);

  return {
    snapshotName,
    snapshotDir,
    manifest,
    fullCommandHint:
      mode === 'sandbox-safe'
        ? `node "${path.join(os.homedir(), '.gemini', 'config', 'skills', 'agy-config-backup', 'scripts', 'backup.mjs')}" backup`
        : null,
  };
}

function loadSnapshots(outDir) {
  if (!fs.existsSync(outDir)) return [];
  const entries = fs.readdirSync(outDir, { withFileTypes: true });
  const snapshots = [];

  for (const entry of entries) {
    if (!entry.isDirectory()) continue;
    const snapDir = path.join(outDir, entry.name);
    const manifestPath = path.join(snapDir, 'manifest.json');
    if (!fs.existsSync(manifestPath)) continue;
    try {
      const manifest = JSON.parse(fs.readFileSync(manifestPath, 'utf8'));
      snapshots.push({
        snapshotName: entry.name,
        snapshotDir: snapDir,
        manifest,
      });
    } catch {
      // skip invalid manifest
    }
  }

  snapshots.sort(
    (a, b) =>
      String(b.manifest.createdAt || '').localeCompare(String(a.manifest.createdAt || '')) ||
      b.snapshotName.localeCompare(a.snapshotName),
  );
  return snapshots;
}

function resolveSnapshot(outDir, targetName) {
  const snapshots = loadSnapshots(outDir);
  if (snapshots.length === 0) {
    throw new Error(`No snapshots found in ${outDir}`);
  }
  if (!targetName || targetName === 'latest') {
    return snapshots[0];
  }
  const found = snapshots.find((s) => s.snapshotName === targetName);
  if (!found) {
    throw new Error(`Snapshot "${targetName}" not found in ${outDir}`);
  }
  return found;
}

function runDiff(targetName, opts) {
  const snap = resolveSnapshot(opts.out, targetName);
  const manifest = snap.manifest;

  const unchanged = [];
  const modified = [];
  const missingLive = [];
  const skippedProtected = [];
  const expectedTargets = new Set();

  for (const entry of manifest.files) {
    expectedTargets.add(entry.logicalPath);
    if (entry.protected && opts.skipProtected) {
      skippedProtected.push({
        logicalPath: entry.logicalPath,
        relativeTarget: entry.relativeTarget,
        reason: 'skipped_by_flag',
      });
      continue;
    }

    const livePath = path.join(opts.home, entry.relativeTarget);
    let st;
    try {
      st = fs.statSync(livePath);
    } catch (err) {
      if (err?.code === 'ENOENT') {
        missingLive.push(entry.logicalPath);
      } else {
        skippedProtected.push({
          logicalPath: entry.logicalPath,
          relativeTarget: entry.relativeTarget,
          reason: err?.code || 'ACCESS_DENIED',
        });
      }
      continue;
    }

    if (!st.isFile()) {
      missingLive.push(entry.logicalPath);
      continue;
    }

    try {
      const liveHash = sha256File(livePath);
      if (liveHash.sha256 === entry.sha256) {
        unchanged.push(entry.logicalPath);
      } else {
        modified.push({
          logicalPath: entry.logicalPath,
          snapshotBytes: entry.bytes,
          liveBytes: liveHash.bytes,
        });
      }
    } catch (err) {
      skippedProtected.push({
        logicalPath: entry.logicalPath,
        relativeTarget: entry.relativeTarget,
        reason: err?.code || 'ACCESS_DENIED',
      });
    }
  }

  const liveNormal = walkNormalFiles(opts.home);
  const extraLive = liveNormal
    .filter((item) => !expectedTargets.has(item.logicalPath))
    .map((item) => item.logicalPath);

  if (!opts.skipProtected) {
    for (const prot of PROTECTED_FILES) {
      if (expectedTargets.has(prot.logicalPath)) continue;
      const absPath = path.join(opts.home, prot.relativeTarget);
      try {
        if (fs.statSync(absPath).isFile()) {
          extraLive.push(prot.logicalPath);
        }
      } catch {
        // ignore missing or inaccessible
      }
    }
  }

  return {
    snapshotName: snap.snapshotName,
    snapshotDir: snap.snapshotDir,
    mode: manifest.mode,
    unchangedCount: unchanged.length,
    modified,
    missingLive,
    extraLive,
    skippedProtected,
  };
}

function verifySnapshotIntegrity(snap) {
  const filesRoot = path.join(snap.snapshotDir, 'files');
  const failures = [];

  for (const entry of snap.manifest.files) {
    const srcPath = path.join(filesRoot, entry.logicalPath);
    if (!fs.existsSync(srcPath)) {
      failures.push({ logicalPath: entry.logicalPath, reason: 'missing_in_snapshot' });
      continue;
    }
    const actual = sha256File(srcPath);
    if (actual.sha256 !== entry.sha256) {
      failures.push({
        logicalPath: entry.logicalPath,
        reason: 'sha256_mismatch',
        expected: entry.sha256,
        actual: actual.sha256,
      });
    }
  }
  return failures;
}

function runRestore(targetName, opts) {
  const snap = resolveSnapshot(opts.out, targetName);
  const integrityFailures = verifySnapshotIntegrity(snap);
  if (integrityFailures.length > 0) {
    const detail = integrityFailures
      .map((f) => `${f.logicalPath} (${f.reason})`)
      .join('; ');
    const err = new Error(`Snapshot integrity check failed: ${detail}`);
    err.integrityFailures = integrityFailures;
    throw err;
  }

  const apply = Boolean(opts.apply) && !opts.dryRun;
  const filesRoot = path.join(snap.snapshotDir, 'files');

  const toCreate = [];
  const toOverwrite = [];
  const unchanged = [];
  const skippedProtected = [];

  for (const entry of snap.manifest.files) {
    if (entry.protected && opts.skipProtected) {
      skippedProtected.push({
        logicalPath: entry.logicalPath,
        relativeTarget: entry.relativeTarget,
        reason: 'skipped_by_flag',
      });
      continue;
    }

    const livePath = path.join(opts.home, entry.relativeTarget);
    let exists = false;
    let same = false;
    try {
      if (fs.existsSync(livePath) && fs.statSync(livePath).isFile()) {
        exists = true;
        same = sha256File(livePath).sha256 === entry.sha256;
      }
    } catch (err) {
      skippedProtected.push({
        logicalPath: entry.logicalPath,
        relativeTarget: entry.relativeTarget,
        reason: err?.code || 'ACCESS_DENIED',
      });
      continue;
    }

    if (!exists) {
      toCreate.push(entry);
    } else if (!same) {
      toOverwrite.push(entry);
    } else {
      unchanged.push(entry);
    }
  }

  let preRestoreSnapshot = null;
  const restored = [];

  if (apply) {
    const pre = runBackup({
      ...opts,
      label: 'pre-restore',
    });
    preRestoreSnapshot = pre.snapshotName;

    for (const entry of [...toCreate, ...toOverwrite]) {
      const srcPath = path.join(filesRoot, entry.logicalPath);
      const destPath = path.join(opts.home, entry.relativeTarget);
      try {
        fs.mkdirSync(path.dirname(destPath), { recursive: true });
        fs.copyFileSync(srcPath, destPath);
        restored.push(entry.logicalPath);
      } catch (err) {
        skippedProtected.push({
          logicalPath: entry.logicalPath,
          relativeTarget: entry.relativeTarget,
          reason: err?.code || err?.message || 'WRITE_ERROR',
        });
      }
    }
  }

  return {
    snapshotName: snap.snapshotName,
    dryRun: !apply,
    integrityVerified: true,
    preRestoreSnapshot,
    toCreate: toCreate.map((e) => e.logicalPath),
    toOverwrite: toOverwrite.map((e) => e.logicalPath),
    unchangedCount: unchanged.length,
    restored,
    skippedProtected,
  };
}

function formatBackupText(res) {
  const m = res.manifest;
  const lines = [];
  lines.push('=== Antigravity Config Backup ===');
  lines.push(`Snapshot : ${res.snapshotName}`);
  lines.push(`Path     : ${res.snapshotDir}`);
  lines.push(`Mode     : ${m.mode}`);
  lines.push(`Files    : ${m.fileCount} (${m.totalBytes} B) | Plugins recorded: ${m.pluginsCount}`);
  if (m.skippedProtected.length > 0) {
    lines.push('Skipped (protected boundary):');
    for (const sp of m.skippedProtected) {
      lines.push(`  - ${sp.logicalPath} (${sp.reason})`);
    }
  }
  if (res.fullCommandHint) {
    lines.push('');
    lines.push(`Full backup command (run in your terminal):`);
    lines.push(`  ${res.fullCommandHint}`);
  }
  return lines.join('\n');
}

function formatListText(snapshots, outDir) {
  const lines = [];
  lines.push(`=== Antigravity Snapshots (${outDir}) ===`);
  if (snapshots.length === 0) {
    lines.push('(no snapshots found)');
    return lines.join('\n');
  }
  lines.push('  Snapshot                             Mode          Files  Plugins  Skipped  CreatedAt');
  for (const s of snapshots) {
    const m = s.manifest;
    const nameCol = s.snapshotName.padEnd(36);
    const modeCol = String(m.mode || 'unknown').padEnd(13);
    const fCol = String(m.fileCount ?? 0).padStart(5);
    const pCol = String(m.pluginsCount ?? 0).padStart(8);
    const skCol = String((m.skippedProtected || []).length).padStart(8);
    lines.push(`  ${nameCol} ${modeCol} ${fCol} ${pCol} ${skCol}  ${m.createdAt || ''}`);
  }
  return lines.join('\n');
}

function formatDiffText(res) {
  const lines = [];
  lines.push(`=== Config Diff vs Snapshot: ${res.snapshotName} (${res.mode}) ===`);
  lines.push(
    `Summary: unchanged=${res.unchangedCount} | modified=${res.modified.length} | missingLive=${res.missingLive.length} | extraLive=${res.extraLive.length} | skippedProtected=${res.skippedProtected.length}`,
  );
  if (res.modified.length > 0) {
    lines.push('Modified:');
    for (const m of res.modified) {
      lines.push(`  - ${m.logicalPath} (snap=${m.snapshotBytes} B, live=${m.liveBytes} B)`);
    }
  }
  if (res.missingLive.length > 0) {
    lines.push('Missing in live:');
    for (const p of res.missingLive) lines.push(`  - ${p}`);
  }
  if (res.extraLive.length > 0) {
    lines.push('Extra in live (not in snapshot):');
    for (const p of res.extraLive) lines.push(`  - ${p}`);
  }
  if (res.skippedProtected.length > 0) {
    lines.push('Skipped (protected boundary):');
    for (const sp of res.skippedProtected) lines.push(`  - ${sp.logicalPath} (${sp.reason})`);
  }
  return lines.join('\n');
}

function formatRestoreText(res) {
  const lines = [];
  lines.push(`=== Config Restore (${res.dryRun ? 'DRY-RUN' : 'APPLIED'}): ${res.snapshotName} ===`);
  lines.push(`Integrity check : ${res.integrityVerified ? 'PASS (SHA-256 verified)' : 'FAIL'}`);
  if (res.preRestoreSnapshot) {
    lines.push(`Pre-restore snap: ${res.preRestoreSnapshot}`);
  }
  lines.push(
    `Summary         : toCreate=${res.toCreate.length} | toOverwrite=${res.toOverwrite.length} | unchanged=${res.unchangedCount} | restored=${res.restored.length} | skippedProtected=${res.skippedProtected.length}`,
  );
  if (res.toCreate.length > 0) {
    lines.push(`${res.dryRun ? 'Would create' : 'Created'}:`);
    for (const p of res.toCreate) lines.push(`  - ${p}`);
  }
  if (res.toOverwrite.length > 0) {
    lines.push(`${res.dryRun ? 'Would overwrite' : 'Overwritten'}:`);
    for (const p of res.toOverwrite) lines.push(`  - ${p}`);
  }
  if (res.skippedProtected.length > 0) {
    lines.push('Skipped (protected boundary):');
    for (const sp of res.skippedProtected) lines.push(`  - ${sp.logicalPath} (${sp.reason})`);
  }
  return lines.join('\n');
}

function main() {
  const { cmd, positional, opts } = parseCliArgs(process.argv.slice(2));

  try {
    if (cmd === 'backup') {
      const res = runBackup(opts);
      process.stdout.write(opts.json ? `${JSON.stringify(res, null, 2)}\n` : `${formatBackupText(res)}\n`);
      return;
    }

    if (cmd === 'list') {
      const snapshots = loadSnapshots(opts.out);
      if (opts.json) {
        process.stdout.write(
          `${JSON.stringify({ outDir: opts.out, count: snapshots.length, snapshots: snapshots.map((s) => ({ snapshotName: s.snapshotName, snapshotDir: s.snapshotDir, ...s.manifest, files: undefined })) }, null, 2)}\n`,
        );
      } else {
        process.stdout.write(`${formatListText(snapshots, opts.out)}\n`);
      }
      return;
    }

    if (cmd === 'diff') {
      const res = runDiff(positional[0] || 'latest', opts);
      process.stdout.write(opts.json ? `${JSON.stringify(res, null, 2)}\n` : `${formatDiffText(res)}\n`);
      return;
    }

    if (cmd === 'restore') {
      const res = runRestore(positional[0] || 'latest', opts);
      process.stdout.write(opts.json ? `${JSON.stringify(res, null, 2)}\n` : `${formatRestoreText(res)}\n`);
      return;
    }

    process.stdout.write(
      [
        'Usage: node backup.mjs <backup|list|diff|restore> [options]',
        '  backup [options]                 Create snapshot in ~/.gemini/backups/',
        '  list [--out <dir>] [--json]      List snapshots',
        '  diff [snapshot|latest]           Compare live config against snapshot',
        '  restore [snapshot|latest]        Preview (--dry-run default) or apply (--apply)',
        'Options: --out <dir> --label <tag> --skip-protected --home <dir> --dry-run --apply --json',
      ].join('\n') + '\n',
    );
  } catch (err) {
    if (opts.json) {
      process.stderr.write(`${JSON.stringify({ error: err.message, integrityFailures: err.integrityFailures || null })}\n`);
    } else {
      process.stderr.write(`Error: ${err.message}\n`);
    }
    process.exit(1);
  }
}

main();
