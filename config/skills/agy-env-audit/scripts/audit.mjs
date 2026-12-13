#!/usr/bin/env node
/**
 * Antigravity Environment & Configuration Read-Only Auditor
 *
 * Strictly read-only:
 * - Never writes, modifies, or deletes any files.
 * - Never reads protected config.json (only checks presence via readdirSync).
 * - Skips node_modules and .git directories cleanly.
 */

import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const NATIVE_HOOK_EVENTS = new Set([
  'SessionStart',
  'PreToolUse',
  'PostToolUse',
  'PreInvocation',
  'PostInvocation',
  'Stop',
]);

const SKIP_DIRS = new Set(['node_modules', '.git']);
const GEMINI_MD_CAP_BYTES = 24000;
const RULES_BUDGET_TOKENS = 20000;

function parseArgs(argv) {
  let json = false;
  let limit = 10;
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (arg === '--json') {
      json = true;
    } else if (arg === '--limit' && i + 1 < argv.length) {
      const n = Number.parseInt(argv[i + 1], 10);
      if (Number.isFinite(n) && n > 0) {
        limit = n;
      }
      i += 1;
    } else if (arg.startsWith('--limit=')) {
      const n = Number.parseInt(arg.slice('--limit='.length), 10);
      if (Number.isFinite(n) && n > 0) {
        limit = n;
      }
    }
  }
  return { json, limit };
}

function safeReaddir(dirPath, skipped) {
  try {
    return fs.readdirSync(dirPath, { withFileTypes: true });
  } catch (err) {
    if (skipped) {
      skipped.push({ path: dirPath, reason: err?.code || err?.message || 'READ_ERROR' });
    }
    return null;
  }
}

function safeStat(filePath) {
  try {
    return fs.statSync(filePath);
  } catch {
    return null;
  }
}

function safeReadText(filePath, skipped) {
  try {
    return fs.readFileSync(filePath, 'utf8');
  } catch (err) {
    if (skipped) {
      skipped.push({ path: filePath, reason: err?.code || err?.message || 'READ_ERROR' });
    }
    return null;
  }
}

function walkFiles(rootDir, predicate, skipped) {
  const results = [];
  if (!fs.existsSync(rootDir)) return results;
  const stack = [rootDir];
  while (stack.length > 0) {
    const current = stack.pop();
    const entries = safeReaddir(current, skipped);
    if (!entries) continue;
    for (const entry of entries) {
      if (entry.isDirectory()) {
        if (!SKIP_DIRS.has(entry.name)) {
          stack.push(path.join(current, entry.name));
        }
      } else if (entry.isFile()) {
        const fullPath = path.join(current, entry.name);
        if (predicate(entry.name, fullPath)) {
          results.push(fullPath);
        }
      }
    }
  }
  return results;
}

function inspectCoreConfig(configDir, skipped) {
  const entries = safeReaddir(configDir, skipped);
  const entryNames = new Set((entries || []).map((e) => e.name));

  const configJsonPresent = entryNames.has('config.json');
  const hooksJsonPath = path.join(configDir, 'hooks.json');
  const hooksJsonStat = safeStat(hooksJsonPath);

  const mcpPath = path.join(configDir, 'mcp_config.json');
  const mcpStat = safeStat(mcpPath);

  const geminiPath = path.join(configDir, 'GEMINI.md');
  const geminiStat = safeStat(geminiPath);
  let geminiLines = 0;
  if (geminiStat) {
    const content = safeReadText(geminiPath, skipped);
    if (content !== null) {
      geminiLines = content.length === 0 ? 0 : content.split(/\r?\n/).length;
    }
  }
  const geminiPctOfCap = geminiStat
    ? Number(((geminiStat.size / GEMINI_MD_CAP_BYTES) * 100).toFixed(1))
    : 0;

  const projectsDir = path.join(configDir, 'projects');
  const projectEntries = safeReaddir(projectsDir, null) || [];
  const projectJsonCount = projectEntries.filter(
    (e) => e.isFile() && e.name.endsWith('.json'),
  ).length;

  return {
    configDir,
    exists: entries !== null,
    configJson: {
      present: configJsonPresent,
      status: configJsonPresent ? 'protected (skipped by design)' : 'missing',
    },
    geminiMd: {
      path: geminiPath,
      exists: Boolean(geminiStat),
      bytes: geminiStat ? geminiStat.size : 0,
      lines: geminiLines,
      capBytes: GEMINI_MD_CAP_BYTES,
      pctOfCap: geminiPctOfCap,
      nearCap: geminiStat ? geminiStat.size >= GEMINI_MD_CAP_BYTES * 0.75 : false,
    },
    globalHooksJson: {
      path: hooksJsonPath,
      exists: Boolean(hooksJsonStat),
      bytes: hooksJsonStat ? hooksJsonStat.size : 0,
    },
    mcpConfigJson: {
      path: mcpPath,
      exists: Boolean(mcpStat),
      bytes: mcpStat ? mcpStat.size : 0,
    },
    projects: {
      dir: projectsDir,
      jsonCount: projectJsonCount,
    },
  };
}

function classifyHooksFile(filePath, skipped) {
  const stat = safeStat(filePath);
  const raw = safeReadText(filePath, skipped);
  if (raw === null) {
    return {
      path: filePath,
      bytes: stat ? stat.size : 0,
      format: 'unreadable',
      events: [],
      enabledHooks: 0,
    };
  }
  let parsed;
  try {
    parsed = JSON.parse(raw);
  } catch (err) {
    return {
      path: filePath,
      bytes: stat ? stat.size : 0,
      format: `invalid_json (${err.message})`,
      events: [],
      enabledHooks: 0,
    };
  }

  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
    return {
      path: filePath,
      bytes: stat ? stat.size : 0,
      format: 'invalid_root',
      events: [],
      enabledHooks: 0,
    };
  }

  const topKeys = Object.keys(parsed);
  if (topKeys.length === 1 && topKeys[0] === 'hooks' && typeof parsed.hooks === 'object') {
    const innerEvents = Object.keys(parsed.hooks || {});
    return {
      path: filePath,
      bytes: stat ? stat.size : 0,
      format: 'non-native (Claude Code schema)',
      events: innerEvents,
      enabledHooks: 0,
    };
  }

  const foundEvents = new Set();
  let nativeNamedCount = 0;
  let enabledCount = 0;

  for (const key of topKeys) {
    const val = parsed[key];
    if (!val || typeof val !== 'object' || Array.isArray(val)) continue;
    const keys = Object.keys(val);
    const matchedEvents = keys.filter((k) => NATIVE_HOOK_EVENTS.has(k));
    if (matchedEvents.length > 0) {
      nativeNamedCount += 1;
      if (val.enabled !== false) {
        enabledCount += 1;
      }
      for (const ev of matchedEvents) {
        foundEvents.add(ev);
      }
    }
  }

  return {
    path: filePath,
    bytes: stat ? stat.size : 0,
    format: nativeNamedCount > 0 ? 'native' : 'unknown_schema',
    events: [...foundEvents],
    enabledHooks: enabledCount,
  };
}

function inspectHooks(configDir, skipped) {
  const hookFiles = [];
  const globalHooks = path.join(configDir, 'hooks.json');
  if (fs.existsSync(globalHooks)) {
    hookFiles.push(globalHooks);
  }
  const pluginsDir = path.join(configDir, 'plugins');
  const pluginHooks = walkFiles(
    pluginsDir,
    (name) => name === 'hooks.json',
    skipped,
  );
  hookFiles.push(...pluginHooks.sort());
  return hookFiles.map((fp) => classifyHooksFile(fp, skipped));
}

function parseSkillFile(filePath, skipped) {
  const stat = safeStat(filePath);
  const text = safeReadText(filePath, skipped);
  const bytes = stat ? stat.size : 0;
  let frontmatter = '';
  let name = path.basename(path.dirname(filePath));
  let manualOnly = false;

  if (text !== null) {
    const fmMatch = text.match(/^---\r?\n([\s\S]*?)\r?\n---/);
    if (fmMatch) {
      frontmatter = fmMatch[1];
      const nameMatch = frontmatter.match(/^name\s*:\s*(.+)$/m);
      if (nameMatch) {
        name = nameMatch[1].trim().replace(/^['"]|['"]$/g, '');
      }
      if (/^disable-model-invocation\s*:\s*true\b/im.test(frontmatter)) {
        manualOnly = true;
      }
    }
  }

  const promptChars = manualOnly ? 0 : frontmatter.length + filePath.length + 10;
  return {
    name,
    path: filePath,
    bytes,
    manualOnly,
    promptChars,
    estPromptTokens: manualOnly ? 0 : Math.round(promptChars / 4),
  };
}

function inspectSkills(configDir, builtinSkillsDir, skipped) {
  const sources = [
    { label: 'global', dir: path.join(configDir, 'skills') },
    { label: 'builtin', dir: builtinSkillsDir },
  ];

  const pluginsDir = path.join(configDir, 'plugins');
  const pluginEntries = safeReaddir(pluginsDir, skipped) || [];
  for (const entry of pluginEntries) {
    if (entry.isDirectory() && !SKIP_DIRS.has(entry.name)) {
      sources.push({
        label: `plugin:${entry.name}`,
        dir: path.join(pluginsDir, entry.name),
      });
    }
  }

  const bySource = [];
  const totals = {
    totalSkills: 0,
    activeSkills: 0,
    manualOnlySkills: 0,
    bodyBytes: 0,
    promptChars: 0,
    estPromptTokens: 0,
  };

  for (const src of sources) {
    const skillPaths = walkFiles(
      src.dir,
      (name) => name === 'SKILL.md',
      skipped,
    );
    if (skillPaths.length === 0) continue;

    let activeCount = 0;
    let manualOnlyCount = 0;
    let bodyBytes = 0;
    let promptChars = 0;
    const items = [];

    for (const sp of skillPaths) {
      const parsed = parseSkillFile(sp, skipped);
      items.push(parsed);
      bodyBytes += parsed.bytes;
      if (parsed.manualOnly) {
        manualOnlyCount += 1;
      } else {
        activeCount += 1;
        promptChars += parsed.promptChars;
      }
    }

    const estPromptTokens = Math.round(promptChars / 4);
    const highOverhead = estPromptTokens >= 1000 || activeCount >= 10;

    bySource.push({
      source: src.label,
      totalCount: skillPaths.length,
      activeCount,
      manualOnlyCount,
      bodyKB: Number((bodyBytes / 1024).toFixed(1)),
      promptChars,
      estPromptTokens,
      highOverhead,
      items,
    });

    totals.totalSkills += skillPaths.length;
    totals.activeSkills += activeCount;
    totals.manualOnlySkills += manualOnlyCount;
    totals.bodyBytes += bodyBytes;
    totals.promptChars += promptChars;
  }

  totals.estPromptTokens = Math.round(totals.promptChars / 4);
  bySource.sort(
    (a, b) =>
      b.estPromptTokens - a.estPromptTokens ||
      b.totalCount - a.totalCount ||
      a.source.localeCompare(b.source),
  );

  return { totals, bySource };
}

function inspectRules(configDir, geminiMdInfo, skipped) {
  const files = [];
  if (geminiMdInfo.exists) {
    files.push({
      source: 'global:GEMINI.md',
      path: geminiMdInfo.path,
      bytes: geminiMdInfo.bytes,
      estTokens: Math.round(geminiMdInfo.bytes / 4),
    });
  }

  const pluginsDir = path.join(configDir, 'plugins');
  const pluginEntries = safeReaddir(pluginsDir, skipped) || [];
  for (const entry of pluginEntries) {
    if (!entry.isDirectory() || SKIP_DIRS.has(entry.name)) continue;
    const rulesDir = path.join(pluginsDir, entry.name, 'rules');
    if (!fs.existsSync(rulesDir)) continue;
    const mdFiles = walkFiles(
      rulesDir,
      (name) => name.endsWith('.md'),
      skipped,
    );
    for (const mf of mdFiles.sort()) {
      const st = safeStat(mf);
      const bytes = st ? st.size : 0;
      files.push({
        source: `plugin:${entry.name}`,
        path: mf,
        bytes,
        estTokens: Math.round(bytes / 4),
      });
    }
  }

  const totalBytes = files.reduce((acc, f) => acc + f.bytes, 0);
  const estTokens = Math.round(totalBytes / 4);
  const pctOfBudget = Number(((estTokens / RULES_BUDGET_TOKENS) * 100).toFixed(1));

  return {
    budgetTokens: RULES_BUDGET_TOKENS,
    totalBytes,
    estTokens,
    pctOfBudget,
    files,
  };
}

function inspectTranscripts(brainDir, limit, skipped) {
  const found = [];
  const convDirs = safeReaddir(brainDir, skipped) || [];
  for (const entry of convDirs) {
    if (!entry.isDirectory()) continue;
    const tPath = path.join(brainDir, entry.name, '.system_generated', 'logs', 'transcript.jsonl');
    const st = safeStat(tPath);
    if (st && st.isFile()) {
      found.push({
        conversationId: entry.name,
        path: tPath,
        bytes: st.size,
        mtimeMs: st.mtimeMs,
        mtimeIso: new Date(st.mtimeMs).toISOString(),
      });
    }
  }

  found.sort((a, b) => b.mtimeMs - a.mtimeMs);
  const targets = found.slice(0, limit);
  const sessions = [];

  for (const target of targets) {
    const raw = safeReadText(target.path, skipped);
    if (raw === null) continue;
    const lines = raw.split(/\r?\n/);
    const plannerSteps = [];

    for (const line of lines) {
      if (!line.trim()) continue;
      let obj;
      try {
        obj = JSON.parse(line);
      } catch {
        continue;
      }
      if (obj && obj.type === 'PLANNER_RESPONSE') {
        const inputTokens = Number(obj.input_tokens) || 0;
        const cacheReadTokens = Number(obj.cache_read_tokens) || 0;
        const outputTokens = Number(obj.output_tokens) || 0;
        const totalContext = inputTokens + cacheReadTokens;
        plannerSteps.push({
          stepIndex: obj.step_index ?? null,
          model: obj.model || null,
          inputTokens,
          cacheReadTokens,
          outputTokens,
          totalContext,
        });
      }
    }

    if (plannerSteps.length === 0) {
      sessions.push({
        conversationId: target.conversationId,
        mtimeIso: target.mtimeIso,
        bytes: target.bytes,
        turns: 0,
        coldStartTokens: 0,
        maxContext: 0,
        lastContext: 0,
        steadyCacheHitRate: null,
        status: 'EMPTY',
      });
      continue;
    }

    const coldStartTokens = plannerSteps[0].totalContext;
    const lastContext = plannerSteps[plannerSteps.length - 1].totalContext;
    const maxContext = plannerSteps.reduce((m, s) => Math.max(m, s.totalContext), 0);

    let steadyCacheHitRate = null;
    if (plannerSteps.length >= 2) {
      let sumCache = 0;
      let sumTotal = 0;
      for (let i = 1; i < plannerSteps.length; i += 1) {
        sumCache += plannerSteps[i].cacheReadTokens;
        sumTotal += plannerSteps[i].totalContext;
      }
      steadyCacheHitRate = sumTotal > 0 ? Number((sumCache / sumTotal).toFixed(4)) : 0;
    }

    const flags = [];
    if (maxContext >= 180000) flags.push('RED>=180k');
    else if (maxContext >= 120000) flags.push('YELLOW>=120k');
    if (plannerSteps.length >= 3 && steadyCacheHitRate !== null && steadyCacheHitRate < 0.5) {
      flags.push('LOW_CACHE<50%');
    }

    sessions.push({
      conversationId: target.conversationId,
      mtimeIso: target.mtimeIso,
      bytes: target.bytes,
      turns: plannerSteps.length,
      coldStartTokens,
      maxContext,
      lastContext,
      steadyCacheHitRate,
      status: flags.length > 0 ? flags.join(',') : 'OK',
    });
  }

  const withSteady = sessions.filter((s) => s.steadyCacheHitRate !== null);
  const avgSteadyCacheHitRate =
    withSteady.length > 0
      ? Number(
          (
            withSteady.reduce((acc, s) => acc + s.steadyCacheHitRate, 0) / withSteady.length
          ).toFixed(4),
        )
      : null;

  return {
    totalFound: found.length,
    scanned: sessions.length,
    avgSteadyCacheHitRate,
    sessions,
  };
}

function buildRecommendations(report) {
  const recs = [];
  const highPlugins = report.skills.bySource.filter(
    (s) => s.source.startsWith('plugin:') && s.highOverhead,
  );
  if (highPlugins.length > 0) {
    const sumTok = highPlugins.reduce((a, p) => a + p.estPromptTokens, 0);
    const names = highPlugins.map((p) => `${p.source.replace('plugin:', '')} (~${p.estPromptTokens} tok)`).join(', ');
    recs.push(
      `[Skills 負擔] 共 ${highPlugins.length} 個外掛處於高注入負擔（合計 ~${sumTok} est tokens）：${names}。日常未使用時建議在 Plugins Manager 停用。`,
    );
  }

  if (report.core.geminiMd.nearCap) {
    recs.push(
      `[GEMINI.md] 目前大小 ${report.core.geminiMd.bytes} B（${report.core.geminiMd.pctOfCap}%），已接近 24,000 B 上限，建議拆出細節為按需 Skill。`,
    );
  }

  const nonNativeHooks = report.hooks.filter((h) => h.format !== 'native');
  if (nonNativeHooks.length > 0) {
    recs.push(
      `[Hooks 格式] 偵測到 ${nonNativeHooks.length} 份非 Antigravity 原生格式 hooks.json（${nonNativeHooks.map((h) => `${path.basename(path.dirname(path.dirname(h.path)))}/${path.basename(h.path)}: ${h.format}`).join('; ')}），自建 Hook 請務必使用原生頂層具名格式。`,
    );
  }

  const flaggedSessions = report.transcripts.sessions.filter(
    (s) => s.status !== 'OK' && s.status !== 'EMPTY',
  );
  if (flaggedSessions.length > 0) {
    recs.push(
      `[對話健康度] 最近 ${report.transcripts.scanned} 份對話中有 ${flaggedSessions.length} 份曾觸發高水位或低快取警示，建議於長任務適時執行 /compact 或開啟新對話。`,
    );
  }

  if (recs.length === 0) {
    recs.push('目前整體配置健康，無高風險警示。');
  }
  return recs;
}

function formatTextReport(report) {
  const lines = [];
  lines.push('=== Antigravity Environment Read-Only Audit ===');
  lines.push(`Generated: ${report.generatedAt}`);
  lines.push(`Home: ${report.homeDir}`);
  lines.push('');

  lines.push('[1] Core Config (~/.gemini/config)');
  lines.push(`- config.json      : ${report.core.configJson.status}`);
  lines.push(
    `- GEMINI.md        : ${report.core.geminiMd.exists ? `${report.core.geminiMd.bytes} B (${report.core.geminiMd.lines} lines, ${report.core.geminiMd.pctOfCap}% of 24KB cap)` : 'missing'}`,
  );
  lines.push(
    `- hooks.json       : ${report.core.globalHooksJson.exists ? `${report.core.globalHooksJson.bytes} B` : 'not configured'}`,
  );
  lines.push(
    `- mcp_config.json  : ${report.core.mcpConfigJson.exists ? `${report.core.mcpConfigJson.bytes} B` : 'missing'}`,
  );
  lines.push(`- projects/*.json  : ${report.core.projects.jsonCount} files`);
  lines.push('');

  lines.push('[2] Always-On Rules Budget');
  lines.push(
    `- Total: ${report.rules.totalBytes} B (~${report.rules.estTokens} est tokens / ${report.rules.budgetTokens} budget, ${report.rules.pctOfBudget}%)`,
  );
  for (const rf of report.rules.files) {
    lines.push(`  * ${rf.source}: ${rf.bytes} B (~${rf.estTokens} tok) -> ${rf.path}`);
  }
  lines.push('');

  lines.push('[3] Skills Prompt Overhead');
  lines.push(
    `- Totals: ${report.skills.totals.totalSkills} on disk (${report.skills.totals.activeSkills} auto-injected, ${report.skills.totals.manualOnlySkills} manual-only 0-tok), ~${report.skills.totals.estPromptTokens} est prompt tokens, ${(report.skills.totals.bodyBytes / 1024).toFixed(1)} KB total body`,
  );
  lines.push(
    '  Source                       Total  Active  Manual  EstTokens  BodyKB  Flag',
  );
  for (const s of report.skills.bySource) {
    const srcCol = s.source.padEnd(28);
    const totCol = String(s.totalCount).padStart(5);
    const actCol = String(s.activeCount).padStart(7);
    const manCol = String(s.manualOnlyCount).padStart(7);
    const tokCol = String(s.estPromptTokens).padStart(10);
    const kbCol = s.bodyKB.toFixed(1).padStart(7);
    const flag = s.highOverhead ? '  [HIGH]' : '';
    lines.push(`  ${srcCol} ${totCol} ${actCol} ${manCol} ${tokCol} ${kbCol}${flag}`);
  }
  lines.push('');

  lines.push('[4] Hooks Inspection');
  if (report.hooks.length === 0) {
    lines.push('- No hooks.json files found.');
  } else {
    for (const h of report.hooks) {
      lines.push(
        `- ${h.path} | format=${h.format} | events=[${h.events.join(', ')}] | ${h.bytes} B`,
      );
    }
  }
  lines.push('');

  lines.push(
    `[5] Recent Transcripts (scanned ${report.transcripts.scanned} of ${report.transcripts.totalFound}, avg steady cache hit=${report.transcripts.avgSteadyCacheHitRate !== null ? `${(report.transcripts.avgSteadyCacheHitRate * 100).toFixed(1)}%` : 'N/A'})`,
  );
  lines.push('  ConversationId                        Turns   ColdStart   MaxCtx    LastCtx   SteadyCache  Status');
  for (const t of report.transcripts.sessions) {
    const idCol = t.conversationId.slice(0, 36).padEnd(36);
    const turnsCol = String(t.turns).padStart(5);
    const coldCol = String(t.coldStartTokens).padStart(11);
    const maxCol = String(t.maxContext).padStart(8);
    const lastCol = String(t.lastContext).padStart(10);
    const cacheCol =
      t.steadyCacheHitRate !== null
        ? `${(t.steadyCacheHitRate * 100).toFixed(1)}%`.padStart(12)
        : 'N/A'.padStart(12);
    lines.push(`  ${idCol} ${turnsCol} ${coldCol} ${maxCol} ${lastCol} ${cacheCol}  ${t.status}`);
  }
  lines.push('');

  lines.push('[6] Recommendations');
  for (const r of report.recommendations) {
    lines.push(`- ${r}`);
  }

  if (report.skipped.length > 0) {
    lines.push('');
    lines.push(`[Skipped Paths: ${report.skipped.length}]`);
    for (const sk of report.skipped.slice(0, 10)) {
      lines.push(`- ${sk.path} (${sk.reason})`);
    }
  }
  return lines.join('\n');
}

function main() {
  const args = parseArgs(process.argv.slice(2));
  const homeDir = os.homedir();
  const configDir = path.join(homeDir, '.gemini', 'config');
  const builtinSkillsDir = path.join(homeDir, '.gemini', 'antigravity', 'builtin', 'skills');
  const brainDir = path.join(homeDir, '.gemini', 'antigravity', 'brain');

  const skipped = [];
  const core = inspectCoreConfig(configDir, skipped);
  const rules = inspectRules(configDir, core.geminiMd, skipped);
  const skills = inspectSkills(configDir, builtinSkillsDir, skipped);
  const hooks = inspectHooks(configDir, skipped);
  const transcripts = inspectTranscripts(brainDir, args.limit, skipped);

  const report = {
    generatedAt: new Date().toISOString(),
    homeDir,
    core,
    rules,
    skills,
    hooks,
    transcripts,
    skipped,
  };
  report.recommendations = buildRecommendations(report);

  if (args.json) {
    process.stdout.write(`${JSON.stringify(report, null, 2)}\n`);
  } else {
    process.stdout.write(`${formatTextReport(report)}\n`);
  }
}

main();
