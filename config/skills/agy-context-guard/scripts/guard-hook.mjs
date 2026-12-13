#!/usr/bin/env node
/**
 * Antigravity PostInvocation Context & Cache Guard Hook
 *
 * - Runs synchronously after tool/model steps finish.
 * - Zero token overhead when silent (`{}`) OR when alerting via `metadata.user_markdown`
 *   with empty `systemMessage: ""`.
 * - Fails open (`{}` + exit 0) on any error so it never blocks conversation turns.
 */

import fs from 'node:fs';

const WARN_CTX = Number(process.env.AGY_GUARD_WARN_CTX) || 120000;
const CRIT_CTX = Number(process.env.AGY_GUARD_CRIT_CTX) || 180000;
const MIN_CACHE_HIT = Number(process.env.AGY_GUARD_MIN_CACHE) || 0.50;
const MIN_CACHE_TURNS = Number(process.env.AGY_GUARD_MIN_TURNS) || 3;

function emit(obj) {
  process.stdout.write(`${JSON.stringify(obj)}\n`);
}

function formatK(tokens) {
  return `${Math.round(tokens / 1000)}k`;
}

function main() {
  let rawStdin = '';
  try {
    rawStdin = fs.readFileSync(0, 'utf8');
  } catch {
    emit({});
    return;
  }

  let payload;
  try {
    payload = rawStdin.trim() ? JSON.parse(rawStdin) : null;
  } catch {
    emit({});
    return;
  }

  const transcriptPath = payload?.transcriptPath;
  if (!transcriptPath || typeof transcriptPath !== 'string') {
    emit({});
    return;
  }

  let content;
  try {
    content = fs.readFileSync(transcriptPath, 'utf8');
  } catch {
    emit({});
    return;
  }

  let turnCount = 0;
  let lastPlanner = null;

  const lines = content.split(/\r?\n/);
  for (let i = 0; i < lines.length; i += 1) {
    const line = lines[i];
    if (!line || !line.includes('"PLANNER_RESPONSE"')) continue;

    let entry;
    try {
      entry = JSON.parse(line);
    } catch {
      continue;
    }

    if (entry && entry.type === 'PLANNER_RESPONSE') {
      const hasTokens =
        typeof entry.input_tokens === 'number' ||
        typeof entry.cache_read_tokens === 'number';
      if (hasTokens) {
        turnCount += 1;
        lastPlanner = entry;
      }
    }
  }

  if (!lastPlanner) {
    emit({});
    return;
  }

  const inputTokens = Number(lastPlanner.input_tokens) || 0;
  const cacheReadTokens = Number(lastPlanner.cache_read_tokens) || 0;
  const totalContext = inputTokens + cacheReadTokens;
  const cacheHitRate = totalContext > 0 ? cacheReadTokens / totalContext : 1;

  const isRed = totalContext >= CRIT_CTX;
  const isYellow = !isRed && totalContext >= WARN_CTX;
  const isLowCache =
    turnCount >= MIN_CACHE_TURNS &&
    totalContext > 0 &&
    cacheHitRate < MIN_CACHE_HIT;

  if (!isRed && !isYellow && !isLowCache) {
    emit({});
    return;
  }

  const badges = [];
  if (isRed) badges.push(`🔴 高水位 ${formatK(totalContext)} (>=${formatK(CRIT_CTX)})`);
  else if (isYellow) badges.push(`🟡 水位警示 ${formatK(totalContext)} (>=${formatK(WARN_CTX)})`);

  if (isLowCache) {
    badges.push(`⚠️ 低快取 ${(cacheHitRate * 100).toFixed(1)}% (<${Math.round(MIN_CACHE_HIT * 100)}%)`);
  }

  const cacheText = `快取 ${(cacheHitRate * 100).toFixed(1)}%`;
  const actionHint = isRed
    ? '建議立即執行 `/compact` 或先跑 `/agy-context-guard` 產出交接摘要後開新對話'
    : '建議適時執行 `/compact` 或用 `/agy-context-guard` 追查耗用步驟';

  const message = `**Context Guard**｜${badges.join(' · ')}｜第 ${turnCount} 輪 · 總上下文 ${formatK(totalContext)} · ${cacheText} — ${actionHint}。`;

  emit({
    injectSteps: [
      {
        systemMessage: {
          systemMessage: '',
          metadata: {
            user_markdown: message,
          },
        },
      },
    ],
  });
}

try {
  main();
} catch {
  emit({});
}
