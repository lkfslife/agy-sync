#!/usr/bin/env node
/**
 * Antigravity Context & Cache Diagnostics (`agy-context-guard`)
 *
 * Analyzes a conversation's transcript.jsonl to report:
 * - Context growth and steady-state cache hit rate
 * - Top N token-spike turns with tool & cache-invalidation attribution
 * - Recent user prompts to assist with pre-compaction handoff summaries
 */

import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

function parseArgs(argv) {
  let transcriptPath = null;
  let top = 5;
  let json = false;

  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (arg === '--json') {
      json = true;
    } else if (arg === '--top' && i + 1 < argv.length) {
      const n = Number.parseInt(argv[i + 1], 10);
      if (Number.isFinite(n) && n > 0) top = n;
      i += 1;
    } else if (arg.startsWith('--top=')) {
      const n = Number.parseInt(arg.slice('--top='.length), 10);
      if (Number.isFinite(n) && n > 0) top = n;
    } else if (!arg.startsWith('-') && !transcriptPath) {
      transcriptPath = arg;
    }
  }

  return { transcriptPath, top, json };
}

function findLatestTranscript() {
  const brainDir = path.join(os.homedir(), '.gemini', 'antigravity', 'brain');
  if (!fs.existsSync(brainDir)) return null;

  let latest = null;
  let entries;
  try {
    entries = fs.readdirSync(brainDir, { withFileTypes: true });
  } catch {
    return null;
  }

  for (const entry of entries) {
    if (!entry.isDirectory()) continue;
    const candidate = path.join(
      brainDir,
      entry.name,
      '.system_generated',
      'logs',
      'transcript.jsonl',
    );
    try {
      const st = fs.statSync(candidate);
      if (st.isFile() && (!latest || st.mtimeMs > latest.mtimeMs)) {
        latest = { path: candidate, mtimeMs: st.mtimeMs };
      }
    } catch {
      // ignore missing transcript
    }
  }
  return latest ? latest.path : null;
}

function extractToolNames(toolCalls) {
  if (!Array.isArray(toolCalls)) return [];
  const names = [];
  for (const tc of toolCalls) {
    const n = tc?.name || tc?.function?.name || tc?.toolName;
    if (typeof n === 'string' && n) names.push(n);
  }
  return names;
}

function extractTextSnippet(content, maxLen = 120) {
  if (!content) return '';
  let text = '';
  if (typeof content === 'string') {
    text = content;
  } else if (Array.isArray(content)) {
    text = content
      .map((part) => (typeof part === 'string' ? part : part?.text || ''))
      .join(' ');
  } else if (typeof content === 'object') {
    text = content.text || content.userMessage || JSON.stringify(content);
  }
  const normalized = text.replace(/\s+/g, ' ').trim();
  if (normalized.length <= maxLen) return normalized;
  return `${normalized.slice(0, maxLen)}...`;
}

function analyzeTranscript(filePath, topN) {
  const raw = fs.readFileSync(filePath, 'utf8');
  const lines = raw.split(/\r?\n/);

  const turns = [];
  const userInputs = [];
  let pendingGenericCount = 0;
  let pendingGenericChars = 0;
  let prevPlanner = null;

  for (let i = 0; i < lines.length; i += 1) {
    const line = lines[i];
    if (!line.trim()) continue;

    let entry;
    try {
      entry = JSON.parse(line);
    } catch {
      continue;
    }

    if (!entry || typeof entry !== 'object') continue;

    if (entry.type === 'USER_INPUT') {
      const snippet = extractTextSnippet(entry.content, 120);
      if (snippet) {
        userInputs.push({
          stepIndex: entry.step_index ?? null,
          createdAt: entry.created_at || null,
          snippet,
        });
      }
      pendingGenericChars += line.length;
      continue;
    }

    if (entry.type === 'GENERIC') {
      pendingGenericCount += 1;
      pendingGenericChars += line.length;
      continue;
    }

    if (entry.type === 'PLANNER_RESPONSE') {
      const hasTokens =
        typeof entry.input_tokens === 'number' ||
        typeof entry.cache_read_tokens === 'number';
      if (!hasTokens) continue;

      const turnNum = turns.length + 1;
      const inputTokens = Number(entry.input_tokens) || 0;
      const cacheReadTokens = Number(entry.cache_read_tokens) || 0;
      const outputTokens = Number(entry.output_tokens) || 0;
      const totalContext = inputTokens + cacheReadTokens;
      const cacheHitRate = totalContext > 0 ? cacheReadTokens / totalContext : 1;
      const deltaContext = prevPlanner ? totalContext - prevPlanner.totalContext : totalContext;
      const prevTools = prevPlanner ? prevPlanner.toolCalls : [];
      const model = entry.model || 'unknown';

      let attribution = 'normal_growth';
      if (turnNum === 1) {
        attribution = 'cold_start';
      } else if (prevPlanner && prevPlanner.model !== model) {
        attribution = 'model_switch';
      } else if (
        cacheHitRate < 0.5 ||
        (prevPlanner && turnNum >= 3 && cacheHitRate < prevPlanner.cacheHitRate - 0.25)
      ) {
        attribution = 'cache_invalidation';
      } else if (pendingGenericChars >= 20000 || inputTokens >= 15000) {
        attribution = 'large_tool_output';
      }

      const record = {
        turn: turnNum,
        stepIndex: entry.step_index ?? null,
        createdAt: entry.created_at || null,
        model,
        inputTokens,
        cacheReadTokens,
        outputTokens,
        totalContext,
        deltaContext,
        cacheHitRate: Number(cacheHitRate.toFixed(4)),
        toolCalls: extractToolNames(entry.tool_calls),
        prevTools,
        intermediateGenericSteps: pendingGenericCount,
        intermediateGenericChars: pendingGenericChars,
        attribution,
      };

      turns.push(record);
      prevPlanner = record;
      pendingGenericCount = 0;
      pendingGenericChars = 0;
    }
  }

  const coldStartTokens = turns.length > 0 ? turns[0].totalContext : 0;
  const lastContext = turns.length > 0 ? turns[turns.length - 1].totalContext : 0;
  const maxContext = turns.reduce((m, t) => Math.max(m, t.totalContext), 0);

  let steadyCacheHitRate = null;
  let minSteadyCacheHitRate = null;
  let cacheBreakCount = 0;

  if (turns.length >= 2) {
    let sumCache = 0;
    let sumTotal = 0;
    let minHit = 1;
    for (let i = 1; i < turns.length; i += 1) {
      const t = turns[i];
      sumCache += t.cacheReadTokens;
      sumTotal += t.totalContext;
      if (t.cacheHitRate < minHit) minHit = t.cacheHitRate;
      if (t.attribution === 'cache_invalidation' || t.cacheHitRate < 0.5) {
        cacheBreakCount += 1;
      }
    }
    steadyCacheHitRate = sumTotal > 0 ? Number((sumCache / sumTotal).toFixed(4)) : 0;
    minSteadyCacheHitRate = Number(minHit.toFixed(4));
  }

  const spikePool = turns.length >= 2 ? turns.slice(1) : turns;
  const topSpikes = [...spikePool]
    .sort((a, b) => b.inputTokens - a.inputTokens || b.totalContext - a.totalContext)
    .slice(0, topN);

  const st = fs.statSync(filePath);
  const parts = filePath.split(path.sep);
  const brainIdx = parts.lastIndexOf('brain');
  const conversationId =
    brainIdx >= 0 && brainIdx + 1 < parts.length ? parts[brainIdx + 1] : path.basename(path.dirname(filePath));

  return {
    transcriptPath: filePath,
    conversationId,
    fileBytes: st.size,
    summary: {
      turns: turns.length,
      coldStartTokens,
      maxContext,
      lastContext,
      steadyCacheHitRate,
      minSteadyCacheHitRate,
      cacheBreakCount,
      level:
        lastContext >= 180000
          ? 'RED'
          : lastContext >= 120000
            ? 'YELLOW'
            : turns.length >= 3 && steadyCacheHitRate !== null && steadyCacheHitRate < 0.5
              ? 'LOW_CACHE'
              : 'OK',
    },
    topSpikes,
    recentUserInputs: userInputs.slice(-5),
    turns,
  };
}

function formatText(report) {
  const s = report.summary;
  const lines = [];
  lines.push('=== Antigravity Context & Cache Diagnostics ===');
  lines.push(`Conversation : ${report.conversationId}`);
  lines.push(`Transcript   : ${report.transcriptPath} (${report.fileBytes} B)`);
  lines.push(
    `Summary      : turns=${s.turns} | coldStart=${s.coldStartTokens} | lastCtx=${s.lastContext} | maxCtx=${s.maxContext} | status=${s.level}`,
  );
  lines.push(
    `Cache Health : steadyHit=${s.steadyCacheHitRate !== null ? `${(s.steadyCacheHitRate * 100).toFixed(1)}%` : 'N/A'} | minSteadyHit=${s.minSteadyCacheHitRate !== null ? `${(s.minSteadyCacheHitRate * 100).toFixed(1)}%` : 'N/A'} | cacheBreaks=${s.cacheBreakCount}`,
  );
  lines.push('');

  lines.push(`Top ${report.topSpikes.length} Token-Spike Turns (uncached input_tokens, excluding turn 1 when >=2 turns):`);
  lines.push('  Turn  Step  UncachedIn  CacheRead   TotalCtx  CacheHit  Cause               PrevTools');
  for (const sp of report.topSpikes) {
    const tCol = String(sp.turn).padStart(4);
    const sCol = String(sp.stepIndex ?? '-').padStart(5);
    const inCol = String(sp.inputTokens).padStart(10);
    const caCol = String(sp.cacheReadTokens).padStart(10);
    const totCol = String(sp.totalContext).padStart(10);
    const hitCol = `${(sp.cacheHitRate * 100).toFixed(1)}%`.padStart(9);
    const causeCol = sp.attribution.padEnd(19);
    const tools = sp.prevTools.length > 0 ? sp.prevTools.join(', ') : '(user_input/start)';
    lines.push(`  ${tCol} ${sCol} ${inCol} ${caCol} ${totCol} ${hitCol}  ${causeCol} ${tools}`);
  }
  lines.push('');

  lines.push('Recent User Inputs:');
  if (report.recentUserInputs.length === 0) {
    lines.push('  (none)');
  } else {
    for (const ui of report.recentUserInputs) {
      lines.push(`  - [step ${ui.stepIndex ?? '?'}] ${ui.snippet}`);
    }
  }
  return lines.join('\n');
}

function main() {
  const args = parseArgs(process.argv.slice(2));
  const target = args.transcriptPath || findLatestTranscript();
  if (!target || !fs.existsSync(target)) {
    process.stderr.write('No transcript.jsonl found.\n');
    process.exit(1);
  }

  const report = analyzeTranscript(target, args.top);
  if (args.json) {
    process.stdout.write(`${JSON.stringify(report, null, 2)}\n`);
  } else {
    process.stdout.write(`${formatText(report)}\n`);
  }
}

main();
