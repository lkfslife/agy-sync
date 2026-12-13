#!/usr/bin/env node
/**
 * Antigravity Multi-Machine Sync Checker (`agy-sync`)
 *
 * Strictly READ-ONLY against both `~/.gemini/config/` and the `agy-sync` git repo.
 * Only writes its own lightweight cooldown cache in `~/.gemini/cache/agy-sync-check.json`.
 *
 * Modes:
 *   --hook    SessionStart hook mode (4h remote cooldown, 2.5s timeout, 0-token user_markdown alert,
 *             silent `{}` when fully synced, fail-open on any error).
 *   --status  Interactive CLI report (forces live remote check, 5s timeout).
 *   --json    Output raw JSON report (implies --status).
 *   --force   Ignore remote cooldown cache.
 */

import crypto from 'node:crypto';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const HOME = os.homedir();
const HOME_POSIX = HOME.replace(/\\/g, '/');
const LIVE_CONFIG_DIR = path.join(HOME, '.gemini', 'config');
const LIVE_SKILLS_DIR = path.join(LIVE_CONFIG_DIR, 'skills');
const LIVE_SIDECARS_DIR = path.join(LIVE_CONFIG_DIR, 'sidecars');
const CACHE_FILE = path.join(HOME, '.gemini', 'cache', 'agy-sync-check.json');

const DEFAULT_COOLDOWN_HOURS = Number(process.env.AGY_SYNC_CHECK_INTERVAL_HOURS) || 4;
const COOLDOWN_MS = DEFAULT_COOLDOWN_HOURS * 60 * 60 * 1000;

// Skills installed directly by setup.ps1 (Matt Pocock skills), intentionally not stored in agy-sync/config/skills
const SETUP_MANAGED_SKILLS = new Set([
  'grill-me',
  'grilling',
  'tdd',
  'diagnosing-bugs',
]);

function emitJson(obj) {
  process.stdout.write(`${JSON.stringify(obj)}\n`);
}

function isValidSyncRepo(dir) {
  if (!dir) return false;
  try {
    return (
      fs.existsSync(path.join(dir, '.git')) &&
      fs.existsSync(path.join(dir, 'config', 'GEMINI.md'))
    );
  } catch {
    return false;
  }
}

function findSyncRepo() {
  const candidates = [
    process.env.AGY_SYNC_DIR,
    path.join(HOME, 'agy-sync'),
    path.join(HOME, 'Documents', 'AGY', 'agy-sync'),
  ].filter(Boolean);

  for (const dir of candidates) {
    if (isValidSyncRepo(dir)) return dir;
  }
  return null;
}

function runGit(repoDir, args, timeoutMs = 3000) {
  try {
    const out = execFileSync('git', ['-C', repoDir, ...args], {
      encoding: 'utf8',
      timeout: timeoutMs,
      stdio: ['ignore', 'pipe', 'pipe'],
      windowsHide: true,
    });
    return { ok: true, stdout: out.trimEnd() };
  } catch (err) {
    return { ok: false, stdout: '', error: err?.message || 'git failed' };
  }
}

function sha256File(filePath) {
  const buf = fs.readFileSync(filePath);
  return crypto.createHash('sha256').update(buf).digest('hex');
}

function sha256WithHomeExpansion(filePath) {
  if (path.extname(filePath).toLowerCase() !== '.json') {
    return sha256File(filePath);
  }
  const text = fs.readFileSync(filePath, 'utf8').replaceAll('{{HOME_POSIX}}', HOME_POSIX);
  return crypto.createHash('sha256').update(Buffer.from(text, 'utf8')).digest('hex');
}

function collectFilesRecursive(rootDir, relPrefix = '', { expandHomeJson = false } = {}) {
  const map = new Map();
  if (!fs.existsSync(rootDir)) return map;
  const entries = fs.readdirSync(rootDir, { withFileTypes: true });
  for (const entry of entries) {
    if (entry.name === '.git' || entry.name === 'node_modules') continue;
    if (/\.bak\.\d{8}-\d{6}$/.test(entry.name)) continue;
    const fullPath = path.join(rootDir, entry.name);
    const relPath = relPrefix ? `${relPrefix}/${entry.name}` : entry.name;
    if (entry.isDirectory()) {
      const sub = collectFilesRecursive(fullPath, relPath, { expandHomeJson });
      for (const [k, v] of sub) map.set(k, v);
    } else if (entry.isFile()) {
      map.set(relPath, expandHomeJson ? sha256WithHomeExpansion(fullPath) : sha256File(fullPath));
    }
  }
  return map;
}

function compareLiveToRepo(repoDir) {
  const repoConfigDir = path.join(repoDir, 'config');
  const repoSkillsDir = path.join(repoConfigDir, 'skills');
  const repoSidecarsDir = path.join(repoConfigDir, 'sidecars');

  const modifiedItems = [];
  const missingInLive = [];

  // 1. Compare top-level config files: GEMINI.md, hooks.json
  for (const fileName of ['GEMINI.md', 'hooks.json']) {
    const repoPath = path.join(repoConfigDir, fileName);
    const livePath = path.join(LIVE_CONFIG_DIR, fileName);
    if (!fs.existsSync(repoPath)) continue;
    if (!fs.existsSync(livePath)) {
      missingInLive.push(fileName);
    } else if (sha256File(repoPath) !== sha256File(livePath)) {
      modifiedItems.push(fileName);
    }
  }

  // 2. Compare every managed skill directory in repo/config/skills
  const managedSkillNames = new Set();
  if (fs.existsSync(repoSkillsDir)) {
    const skillDirs = fs
      .readdirSync(repoSkillsDir, { withFileTypes: true })
      .filter((d) => d.isDirectory())
      .map((d) => d.name)
      .sort();

    for (const skillName of skillDirs) {
      managedSkillNames.add(skillName);
      const repoSkillPath = path.join(repoSkillsDir, skillName);
      const liveSkillPath = path.join(LIVE_SKILLS_DIR, skillName);

      if (!fs.existsSync(liveSkillPath)) {
        missingInLive.push(`skills/${skillName}`);
        continue;
      }

      const repoFiles = collectFilesRecursive(repoSkillPath);
      const liveFiles = collectFilesRecursive(liveSkillPath);

      let differs = repoFiles.size !== liveFiles.size;
      if (!differs) {
        for (const [rel, hash] of repoFiles) {
          if (liveFiles.get(rel) !== hash) {
            differs = true;
            break;
          }
        }
      }
      if (differs) {
        modifiedItems.push(`skills/${skillName}`);
      }
    }
  }

  // 2b. Compare every managed sidecar directory in repo/config/sidecars
  const managedSidecarNames = new Set();
  if (fs.existsSync(repoSidecarsDir)) {
    const sidecarDirs = fs
      .readdirSync(repoSidecarsDir, { withFileTypes: true })
      .filter((d) => d.isDirectory())
      .map((d) => d.name)
      .sort();

    for (const sidecarName of sidecarDirs) {
      managedSidecarNames.add(sidecarName);
      const repoSidecarPath = path.join(repoSidecarsDir, sidecarName);
      const liveSidecarPath = path.join(LIVE_SIDECARS_DIR, sidecarName);

      if (!fs.existsSync(liveSidecarPath)) {
        missingInLive.push(`sidecars/${sidecarName}`);
        continue;
      }

      const repoFiles = collectFilesRecursive(repoSidecarPath, '', { expandHomeJson: true });
      const liveFiles = collectFilesRecursive(liveSidecarPath);

      let differs = repoFiles.size !== liveFiles.size;
      if (!differs) {
        for (const [rel, hash] of repoFiles) {
          if (liveFiles.get(rel) !== hash) {
            differs = true;
            break;
          }
        }
      }
      if (differs) {
        modifiedItems.push(`sidecars/${sidecarName}`);
      }
    }
  }

  // 3. Safeguard: detect unmanaged new skill directories in ~/.gemini/config/skills/
  const unmanagedSkills = [];
  if (fs.existsSync(LIVE_SKILLS_DIR)) {
    const liveDirs = fs
      .readdirSync(LIVE_SKILLS_DIR, { withFileTypes: true })
      .filter((d) => d.isDirectory())
      .map((d) => d.name)
      .sort();

    for (const dirName of liveDirs) {
      if (dirName.startsWith('.')) continue;
      if (!managedSkillNames.has(dirName) && !SETUP_MANAGED_SKILLS.has(dirName)) {
        unmanagedSkills.push(dirName);
      }
    }
  }

  return {
    managedSkillCount: managedSkillNames.size,
    managedSidecarCount: managedSidecarNames.size,
    modifiedItems,
    missingInLive,
    unmanagedSkills,
  };
}

function readCache() {
  try {
    if (!fs.existsSync(CACHE_FILE)) return null;
    return JSON.parse(fs.readFileSync(CACHE_FILE, 'utf8'));
  } catch {
    return null;
  }
}

function writeCache(data) {
  try {
    fs.mkdirSync(path.dirname(CACHE_FILE), { recursive: true });
    fs.writeFileSync(CACHE_FILE, `${JSON.stringify(data, null, 2)}\n`, 'utf8');
  } catch {
    // Cache write failure should never fail the check
  }
}

function inspectGitState(repoDir, { forceRemote, remoteTimeoutMs }) {
  const branchRes = runGit(repoDir, ['rev-parse', '--abbrev-ref', 'HEAD']);
  const branch = branchRes.ok && branchRes.stdout ? branchRes.stdout : 'main';

  const headRes = runGit(repoDir, ['rev-parse', 'HEAD']);
  const headSha = headRes.ok ? headRes.stdout : '';

  const trackingRes = runGit(repoDir, ['rev-parse', `origin/${branch}`]);
  const trackingSha = trackingRes.ok ? trackingRes.stdout : '';

  const statusRes = runGit(repoDir, ['status', '--porcelain']);
  const dirtyFiles = statusRes.ok && statusRes.stdout
    ? statusRes.stdout.split(/\r?\n/).filter(Boolean)
    : [];

  let localAhead = 0;
  let localBehindTracking = 0;
  if (trackingSha && headSha) {
    const lrRes = runGit(repoDir, ['rev-list', '--left-right', '--count', `${headSha}...${trackingSha}`]);
    if (lrRes.ok) {
      const parts = lrRes.stdout.split(/\s+/);
      localAhead = Number(parts[0]) || 0;
      localBehindTracking = Number(parts[1]) || 0;
    }
  }

  // Determine remote SHA via cooldown cache or live `git ls-remote`
  let remoteSha = '';
  let remoteSource = 'skipped';
  let remoteError = '';
  const now = Date.now();
  const cache = readCache();

  const canUseCache =
    !forceRemote &&
    cache &&
    cache.repoDir === repoDir &&
    cache.branch === branch &&
    cache.trackingSha === trackingSha &&
    typeof cache.checkedAt === 'number' &&
    now - cache.checkedAt < COOLDOWN_MS;

  if (canUseCache) {
    remoteSha = cache.remoteSha || '';
    remoteSource = 'cache';
    remoteError = cache.remoteError || '';
  } else {
    const lsRes = runGit(repoDir, ['ls-remote', 'origin', `refs/heads/${branch}`], remoteTimeoutMs);
    if (lsRes.ok && lsRes.stdout) {
      remoteSha = lsRes.stdout.split(/\s+/)[0] || '';
      remoteSource = 'live';
    } else {
      remoteSource = 'error';
      remoteError = lsRes.error || 'unable to reach origin';
    }
    writeCache({
      repoDir,
      branch,
      trackingSha,
      remoteSha,
      remoteError,
      checkedAt: now,
    });
  }

  // Classify remote vs local git relationship without mutating repo
  let remoteHasNewCommits = false;
  let repoHasUnpushedCommits = localAhead > 0;

  if (localBehindTracking > 0) {
    remoteHasNewCommits = true;
  }

  if (remoteSha && headSha && remoteSha === headSha) {
    // HEAD matches live/cached remote exactly; never emit stale pull/push warnings
    remoteHasNewCommits = false;
    repoHasUnpushedCommits = false;
  } else if (remoteSha && headSha && remoteSha !== headSha) {
    if (remoteSha === trackingSha) {
      // Remote matches our last-known tracking ref; localAhead/localBehindTracking already exact
    } else {
      // Check if remoteSha is already an ancestor of HEAD (e.g. stale cache right after push)
      const ancRes = runGit(repoDir, ['merge-base', '--is-ancestor', remoteSha, headSha]);
      if (ancRes.ok) {
        repoHasUnpushedCommits = true;
      } else {
        remoteHasNewCommits = true;
      }
    }
  }

  return {
    branch,
    headSha,
    trackingSha,
    remoteSha,
    remoteSource,
    remoteError,
    dirtyFiles,
    localAhead,
    localBehindTracking,
    remoteHasNewCommits,
    repoHasUnpushedCommits,
  };
}

function buildReport({ forceRemote, remoteTimeoutMs }) {
  const repoDir = findSyncRepo();
  if (!repoDir) {
    return {
      found: false,
      action: 'REPO_NOT_FOUND',
      repoDir: null,
    };
  }

  const git = inspectGitState(repoDir, { forceRemote, remoteTimeoutMs });
  const live = compareLiveToRepo(repoDir);

  const hasLocalConfigDiff = live.modifiedItems.length > 0 || live.missingInLive.length > 0;
  const hasRepoDirty = git.dirtyFiles.length > 0;
  const hasUnmanaged = live.unmanagedSkills.length > 0;

  const needsPull = git.remoteHasNewCommits;
  const needsPush = git.repoHasUnpushedCommits || hasRepoDirty || hasLocalConfigDiff;

  let action = 'ALL_SYNCED';
  if (needsPull && needsPush) {
    action = 'CONFLICT_BOTH_CHANGED';
  } else if (needsPull) {
    action = 'SUGGEST_PULL';
  } else if (needsPush) {
    action = 'SUGGEST_PUSH';
  } else if (hasUnmanaged) {
    action = 'UNMANAGED_SKILLS_FOUND';
  }

  return {
    found: true,
    action,
    repoDir,
    git,
    live,
    needsPull,
    needsPush,
    hasUnmanaged,
  };
}

function formatHookBanner(report) {
  if (!report.found) return null;
  if (report.action === 'ALL_SYNCED') return null;

  const parts = [];
  const { git, live } = report;

  if (report.action === 'CONFLICT_BOTH_CHANGED') {
    parts.push('⚠️ **雙向皆有變更**（遠端有新設定且本機有異動，請先比對再決定方向）');
  } else {
    if (report.needsPull) {
      const rShort = git.remoteSha ? git.remoteSha.slice(0, 7) : 'origin';
      parts.push(`⬇️ **可同步更新**（遠端 \`${git.branch}\` 有新版本 \`${rShort}\`）`);
    }
    if (report.needsPush) {
      const reasons = [];
      if (live.modifiedItems.length > 0) {
        reasons.push(`本機設定異動: ${live.modifiedItems.slice(0, 3).join(', ')}${live.modifiedItems.length > 3 ? ` 等 ${live.modifiedItems.length} 項` : ''}`);
      }
      if (live.missingInLive.length > 0) {
        reasons.push(`本機尚未套用: ${live.missingInLive.slice(0, 3).join(', ')}`);
      }
      if (git.dirtyFiles.length > 0) {
        reasons.push(`repo 未提交 ${git.dirtyFiles.length} 檔`);
      }
      if (git.repoHasUnpushedCommits) {
        reasons.push(`未推送 ${Math.max(1, git.localAhead)} commit`);
      }
      parts.push(`⬆️ **可同步推送**（${reasons.join('；')}）`);
    }
  }

  if (report.hasUnmanaged) {
    parts.push(`🆕 **發現未納管新 Skill**：\`${live.unmanagedSkills.join('`, `')}\``);
  }

  return `**AGY Sync**｜${parts.join(' · ')} — 請輸入 \`/agy-sync\` 查看明細並確認後再執行同步。`;
}

function printHumanStatus(report) {
  if (!report.found) {
    console.log('[WARN] agy-sync repository not found.');
    console.log('       Checked: $env:AGY_SYNC_DIR, ~\\agy-sync, ~\\Documents\\AGY\\agy-sync');
    return;
  }

  const { git, live } = report;
  const headShort = git.headSha ? git.headSha.slice(0, 7) : '(unknown)';
  const remoteShort = git.remoteSha ? git.remoteSha.slice(0, 7) : '(unreachable)';

  console.log('=== AGY Sync Status (Read-Only) ===');
  console.log(`Repo Path   : ${report.repoDir}`);
  console.log(`Branch      : ${git.branch}`);
  console.log(`Local HEAD  : ${headShort}`);
  console.log(`Remote HEAD : ${remoteShort} (${git.remoteSource}${git.remoteError ? `: ${git.remoteError}` : ''})`);
  const sidecarSuffix = live.managedSidecarCount > 0 ? `, ${live.managedSidecarCount} sidecar(s)` : '';
  console.log(`Managed     : GEMINI.md, hooks.json, ${live.managedSkillCount} skills${sidecarSuffix}`);
  console.log('');

  console.log('--- Remote Direction (同步更新 / Pull) ---');
  if (git.remoteHasNewCommits) {
    console.log(`[UPDATE] Remote origin/${git.branch} has newer commit(s) (${headShort} -> ${remoteShort}).`);
  } else if (git.remoteSource === 'error') {
    console.log('[WARN]   Could not contact GitHub origin (offline or auth issue).');
  } else {
    console.log('[OK]     No newer commits on remote.');
  }
  console.log('');

  console.log('--- Local Direction (同步推送 / Push) ---');
  if (live.modifiedItems.length === 0 && live.missingInLive.length === 0 && git.dirtyFiles.length === 0 && !git.repoHasUnpushedCommits) {
    console.log('[OK]     Live ~/.gemini/config/ and agy-sync repo are fully synced & pushed.');
  } else {
    if (live.modifiedItems.length > 0) {
      console.log(`[DIFF]   Live config differs from repo (${live.modifiedItems.length}):`);
      for (const item of live.modifiedItems) console.log(`         - ${item}`);
    }
    if (live.missingInLive.length > 0) {
      console.log(`[APPLY]  In repo but not yet applied to live config (${live.missingInLive.length}):`);
      for (const item of live.missingInLive) console.log(`         - ${item}`);
    }
    if (git.dirtyFiles.length > 0) {
      console.log(`[DIRTY]  Uncommitted changes in agy-sync repo (${git.dirtyFiles.length}):`);
      for (const line of git.dirtyFiles.slice(0, 15)) console.log(`         ${line}`);
      if (git.dirtyFiles.length > 15) console.log(`         ... (+${git.dirtyFiles.length - 15} more)`);
    }
    if (git.repoHasUnpushedCommits) {
      console.log(`[AHEAD]  Local repo has ${Math.max(1, git.localAhead)} unpushed commit(s).`);
    }
  }
  console.log('');

  console.log('--- Unmanaged Skills Safeguard (未納管防呆) ---');
  if (live.unmanagedSkills.length === 0) {
    console.log('[OK]     No unmanaged skill folders in ~/.gemini/config/skills/.');
  } else {
    console.log(`[NEW]    Found ${live.unmanagedSkills.length} unmanaged skill folder(s) in ~/.gemini/config/skills/:`);
    for (const name of live.unmanagedSkills) console.log(`         - ${name}`);
  }
  console.log('');

  console.log(`Summary Action: ${report.action}`);
}

function main() {
  const args = new Set(process.argv.slice(2));
  const isHook = args.has('--hook');
  const isJson = args.has('--json');
  const isForce = args.has('--force') || args.has('--status') || isJson || !isHook;

  if (isHook) {
    // Drain stdin safely so parent process never gets EPIPE
    try {
      fs.readFileSync(0, 'utf8');
    } catch {
      // ignore
    }

    const report = buildReport({ forceRemote: args.has('--force'), remoteTimeoutMs: 2500 });
    const banner = formatHookBanner(report);
    if (!banner) {
      emitJson({});
      return;
    }

    emitJson({
      injectSteps: [
        {
          systemMessage: {
            systemMessage: '',
            metadata: {
              user_markdown: banner,
            },
          },
        },
      ],
    });
    return;
  }

  const report = buildReport({ forceRemote: isForce, remoteTimeoutMs: 5000 });
  if (isJson) {
    emitJson(report);
  } else {
    printHumanStatus(report);
  }
}

try {
  main();
} catch {
  if (process.argv.includes('--hook')) {
    emitJson({});
  } else {
    process.exitCode = 1;
  }
}
