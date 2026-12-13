#!/usr/bin/env node
/**
 * Read-only update checker for Weekly AGY Update Check.
 * Inspects local plugins/skills/repo state and upstream registries/remotes without mutating anything.
 */

import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const HOME = os.homedir();
const CONFIG_DIR = path.join(HOME, '.gemini', 'config');
const PLUGINS_DIR = path.join(CONFIG_DIR, 'plugins');
const SKILLS_DIR = path.join(CONFIG_DIR, 'skills');
const HISTORY_FILE = path.join(CONFIG_DIR, 'update-history.md');
const SYNC_SCRIPT = path.join(SKILLS_DIR, 'agy-sync', 'scripts', 'sync-check.mjs');

const MATT_POCOCK_SKILLS = ['grill-me', 'grilling', 'tdd', 'diagnosing-bugs'];
const TIMEOUT_MS = 8000;

function readJsonSafe(filePath) {
  try {
    if (!fs.existsSync(filePath)) return null;
    return JSON.parse(fs.readFileSync(filePath, 'utf8'));
  } catch {
    return null;
  }
}

async function fetchJsonSafe(url, timeoutMs = TIMEOUT_MS) {
  try {
    const res = await fetch(url, {
      signal: AbortSignal.timeout(timeoutMs),
      headers: { 'User-Agent': 'agy-weekly-update-check' },
    });
    if (!res.ok) return { ok: false, error: `HTTP ${res.status}` };
    const data = await res.json();
    return { ok: true, data };
  } catch (err) {
    return { ok: false, error: err?.message || 'fetch failed' };
  }
}

function runGit(args, { cwd = undefined, timeoutMs = TIMEOUT_MS } = {}) {
  try {
    const fullArgs = cwd ? ['-C', cwd, ...args] : args;
    const out = execFileSync('git', fullArgs, {
      encoding: 'utf8',
      timeout: timeoutMs,
      stdio: ['ignore', 'pipe', 'pipe'],
      windowsHide: true,
    });
    return { ok: true, stdout: out.trim() };
  } catch (err) {
    return { ok: false, stdout: '', error: err?.message || 'git failed' };
  }
}

function shortSha(sha) {
  return sha ? sha.slice(0, 7) : '-';
}

function formatTaipeiTimestamp(date = new Date()) {
  const parts = new Intl.DateTimeFormat('sv-SE', {
    timeZone: 'Asia/Taipei',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
    second: '2-digit',
    hour12: false,
  }).formatToParts(date);
  const map = Object.fromEntries(parts.map((p) => [p.type, p.value]));
  return `${map.year}-${map.month}-${map.day} ${map.hour}:${map.minute}:${map.second} (Asia/Taipei)`;
}

async function checkAgyFast() {
  const manifestPath = path.join(PLUGINS_DIR, 'agy-fast', 'plugin.json');
  const manifest = readJsonSafe(manifestPath);
  const localVer = manifest?.version ? String(manifest.version) : null;

  const npmRes = await fetchJsonSafe('https://registry.npmjs.org/agy-fast/latest');
  const upstreamVer = npmRes.ok && npmRes.data?.version ? String(npmRes.data.version) : null;

  let status = '檢查失敗';
  let notes = '';

  if (!localVer) {
    notes = '本機未安裝或無法讀取 plugin.json';
  } else if (!upstreamVer) {
    notes = `無法查詢 npm registry (${npmRes.error || 'unknown'})`;
  } else if (localVer === upstreamVer) {
    status = '最新';
    notes = `v${upstreamVer}`;
  } else {
    status = '有更新';
    notes = `https://github.com/INK-Q/agy-fast/releases/tag/v${upstreamVer}`;
  }

  return {
    name: 'agy-fast',
    local: localVer ? `v${localVer}` : '(未找到)',
    upstream: upstreamVer ? `v${upstreamVer}` : '(查詢失敗)',
    status,
    notes,
  };
}

async function checkGitPlugin({ name, dirName, manifestRelPaths, rawPluginUrl }) {
  const pluginDir = path.join(PLUGINS_DIR, dirName);
  let localVer = null;
  for (const rel of manifestRelPaths) {
    const data = readJsonSafe(path.join(pluginDir, rel));
    if (data?.version) {
      localVer = String(data.version);
      break;
    }
  }

  const branchRes = runGit(['rev-parse', '--abbrev-ref', 'HEAD'], { cwd: pluginDir });
  const branch = branchRes.ok && branchRes.stdout ? branchRes.stdout : 'main';
  const headRes = runGit(['rev-parse', 'HEAD'], { cwd: pluginDir });
  const localSha = headRes.ok ? headRes.stdout : '';

  const [remoteRes, upstreamManifestRes] = await Promise.all([
    Promise.resolve(runGit(['ls-remote', 'origin', `refs/heads/${branch}`], { cwd: pluginDir })),
    fetchJsonSafe(rawPluginUrl),
  ]);

  const remoteSha = remoteRes.ok && remoteRes.stdout ? remoteRes.stdout.split(/\s+/)[0] || '' : '';
  const upstreamVer =
    upstreamManifestRes.ok && upstreamManifestRes.data?.version
      ? String(upstreamManifestRes.data.version)
      : null;

  const localDisplay = localVer ? `v${localVer} (\`${shortSha(localSha)}\`)` : `\`${shortSha(localSha)}\``;
  const upstreamDisplay = remoteSha
    ? upstreamVer
      ? `v${upstreamVer} (\`${shortSha(remoteSha)}\`)`
      : `\`${shortSha(remoteSha)}\``
    : '(查詢失敗)';

  let status = '檢查失敗';
  let notes = '';
  if (!localSha) {
    notes = `本機非 git 目錄或未安裝 (${headRes.error || 'missing'})`;
  } else if (!remoteSha) {
    notes = `git ls-remote 失敗 (${remoteRes.error || 'unknown'})`;
  } else if (localSha === remoteSha) {
    status = '最新';
    notes = `branch: ${branch}`;
  } else {
    status = '有更新';
    notes = `branch: ${branch} (${shortSha(localSha)} -> ${shortSha(remoteSha)})`;
  }

  return {
    name,
    local: localDisplay,
    upstream: upstreamDisplay,
    status,
    notes,
  };
}

function readMattPocockBaselineSha() {
  try {
    if (!fs.existsSync(HISTORY_FILE)) return '';
    const content = fs.readFileSync(HISTORY_FILE, 'utf8');
    const match = content.match(/<!--\s*matt-pocock-sha:\s*([0-9a-f]{7,40})\s*-->/i);
    return match ? match[1].toLowerCase() : '';
  } catch {
    return '';
  }
}

function checkMattPocockSkills() {
  const missing = MATT_POCOCK_SKILLS.filter(
    (s) => !fs.existsSync(path.join(SKILLS_DIR, s, 'SKILL.md'))
  );

  let lsRes = runGit(['ls-remote', 'https://github.com/mattpocock/skills.git', 'refs/heads/main']);
  if (!lsRes.ok || !lsRes.stdout) {
    lsRes = runGit(['ls-remote', 'https://github.com/mattpocock/skills.git', 'HEAD']);
  }

  const upstreamSha = lsRes.ok && lsRes.stdout ? (lsRes.stdout.split(/\s+/)[0] || '').toLowerCase() : '';
  const baselineSha = readMattPocockBaselineSha();

  let status = '檢查失敗';
  let notes = '';

  if (!upstreamSha) {
    notes = `無法查詢上游 (${lsRes.error || 'unknown'})`;
  } else if (!baselineSha) {
    status = '首次建檔';
    notes = missing.length > 0 ? `本機缺少 ${missing.length} 項: ${missing.join(', ')}` : '尚無基準 SHA，本次寫入基準';
  } else if (upstreamSha.startsWith(baselineSha) || baselineSha.startsWith(upstreamSha)) {
    status = missing.length > 0 ? '有更新' : '最新';
    notes = missing.length > 0 ? `本機缺少 ${missing.length} 項: ${missing.join(', ')}` : '4 skills 齊全';
  } else {
    status = '有更新';
    notes = missing.length > 0 ? `基準 ${shortSha(baselineSha)} -> ${shortSha(upstreamSha)}；缺 ${missing.join(', ')}` : `基準 ${shortSha(baselineSha)} -> ${shortSha(upstreamSha)}`;
  }

  return {
    name: 'Matt Pocock skills',
    local: baselineSha ? `\`${shortSha(baselineSha)}\`` : '(首次基準)',
    upstream: upstreamSha ? `\`${shortSha(upstreamSha)}\`` : '(查詢失敗)',
    status,
    notes,
    upstreamSha,
    baselineSha,
    missing,
  };
}

function checkAgySync() {
  if (!fs.existsSync(SYNC_SCRIPT)) {
    return {
      name: 'agy-sync',
      local: '(未找到)',
      upstream: '(未找到)',
      status: '檢查失敗',
      notes: `找不到 ${SYNC_SCRIPT}`,
      action: 'MISSING_SCRIPT',
    };
  }

  try {
    const out = execFileSync(process.execPath, [SYNC_SCRIPT, '--json'], {
      encoding: 'utf8',
      timeout: 10000,
      stdio: ['ignore', 'pipe', 'pipe'],
      windowsHide: true,
    });
    const report = JSON.parse(out);
    if (!report.found) {
      return {
        name: 'agy-sync',
        local: '(未找到 repo)',
        upstream: '-',
        status: '檢查失敗',
        notes: '找不到 agy-sync repository',
        action: report.action || 'REPO_NOT_FOUND',
      };
    }

    const head = shortSha(report.git?.headSha);
    const remote = shortSha(report.git?.remoteSha);
    const actionMap = {
      ALL_SYNCED: '最新',
      SUGGEST_PULL: '有遠端更新',
      SUGGEST_PUSH: '有本機待推送',
      CONFLICT_BOTH_CHANGED: '雙向變更',
      UNMANAGED_SKILLS_FOUND: '有未納管 Skill',
    };
    const status = actionMap[report.action] || String(report.action || '檢查失敗');
    const notesParts = [];
    if (report.git?.remoteError) notesParts.push(`remote: ${report.git.remoteError}`);
    if (report.live?.modifiedItems?.length) notesParts.push(`diff: ${report.live.modifiedItems.join(', ')}`);
    if (report.live?.unmanagedSkills?.length) notesParts.push(`unmanaged: ${report.live.unmanagedSkills.join(', ')}`);
    if (report.git?.dirtyFiles?.length) notesParts.push(`dirty: ${report.git.dirtyFiles.length} file(s)`);
    if (report.git?.repoHasUnpushedCommits) notesParts.push(`ahead: ${report.git.localAhead}`);

    return {
      name: 'agy-sync',
      local: `\`${head}\``,
      upstream: `\`${remote}\``,
      status,
      notes: notesParts.length > 0 ? notesParts.join('；') : `action: ${report.action}`,
      action: report.action,
    };
  } catch (err) {
    return {
      name: 'agy-sync',
      local: '(錯誤)',
      upstream: '(錯誤)',
      status: '檢查失敗',
      notes: err?.message || 'sync-check failed',
      action: 'ERROR',
    };
  }
}

function getMarketplaceInfo() {
  const plugins = ['egm', 'gemini-api'];
  return plugins.map((name) => {
    const data = readJsonSafe(path.join(PLUGINS_DIR, name, 'plugin.json'));
    return {
      name,
      version: data?.version ? `v${data.version}` : '(未安裝)',
    };
  });
}

async function main() {
  const isJson = process.argv.includes('--json');
  const checkedAt = formatTaipeiTimestamp();
  const hostname = os.hostname();

  const [agyFast, usageMonitor, superpowers] = await Promise.all([
    checkAgyFast(),
    checkGitPlugin({
      name: 'usage-monitor',
      dirName: 'usage-monitor',
      manifestRelPaths: ['plugin.json'],
      rawPluginUrl: 'https://raw.githubusercontent.com/yuhuan-dev/antigravity-usage-monitor/main/plugin.json',
    }),
    checkGitPlugin({
      name: 'superpowers',
      dirName: 'superpowers',
      manifestRelPaths: [path.join('.antigravity-plugin', 'plugin.json'), 'plugin.json'],
      rawPluginUrl: 'https://raw.githubusercontent.com/obra/superpowers/main/.antigravity-plugin/plugin.json',
    }),
  ]);

  const mattPocock = checkMattPocockSkills();
  const agySync = checkAgySync();
  const marketplace = getMarketplaceInfo();

  const items = [agyFast, usageMonitor, superpowers, mattPocock, agySync];
  const hasUpdates = items.some((item) => item.status !== '最新');
  const mattMetaTag = `<!-- matt-pocock-sha: ${mattPocock.upstreamSha || mattPocock.baselineSha || ''} -->`;

  const result = {
    checkedAt,
    hostname,
    hasUpdates,
    items: items.map(({ name, local, upstream, status, notes }) => ({
      name,
      local,
      upstream,
      status,
      notes,
    })),
    mattPocockSha: mattPocock.upstreamSha || mattPocock.baselineSha || '',
    mattMetaTag,
    marketplace,
  };

  if (isJson) {
    process.stdout.write(`${JSON.stringify(result, null, 2)}\n`);
    return;
  }

  console.log('=== Weekly AGY Update Check (Read-Only) ===');
  console.log(`Checked At : ${checkedAt}`);
  console.log(`Host       : ${hostname}`);
  console.log('');
  console.log('| 項目 | 本機 | 上游 | 狀態 | 備註 |');
  console.log('| :--- | :--- | :--- | :--- | :--- |');
  for (const item of result.items) {
    console.log(`| ${item.name} | ${item.local} | ${item.upstream} | ${item.status} | ${item.notes || '-'} |`);
  }
  console.log('');
  console.log(`Has Updates: ${hasUpdates}`);
  console.log(`Matt Pocock Metadata: ${mattMetaTag}`);
  console.log(
    `Marketplace Plugins (僅供參考): ${marketplace.map((m) => `${m.name} ${m.version}`).join(', ')}`
  );
}

main().catch((err) => {
  console.error(err?.message || err);
  process.exitCode = 1;
});
