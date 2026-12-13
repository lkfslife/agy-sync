---
name: agy-env-audit
description: Read-only audit of local Antigravity configuration, skills prompt overhead, rules budget, hooks schema, and recent transcript cache health. Use when the user asks to audit or inspect environment token overhead.
disable-model-invocation: true
---

# Antigravity Environment Audit (`agy-env-audit`)

Read-only diagnostic skill for inspecting `~/.gemini/config/` and recent conversation transcripts.

## Run Audit

Execute the Node.js audit script (cross-platform, zero dependencies, read-only):

- **Human-readable report**:
  ```bash
  node ~/.gemini/config/skills/agy-env-audit/scripts/audit.mjs
  ```
- **JSON report** (or custom transcript limit):
  ```bash
  node ~/.gemini/config/skills/agy-env-audit/scripts/audit.mjs --json --limit 10
  ```
- On Windows PowerShell if `~` is not expanded by the caller, resolve via `$env:USERPROFILE\.gemini\config\skills\agy-env-audit\scripts\audit.mjs`.

## Reporting Format

Summarize the script output concisely across 5 sections:

1. **Core Config & Rules Budget**: `GEMINI.md` byte size vs 24,000 B cap, always-on plugin rules total vs 20,000-token budget, `hooks.json` / `mcp_config.json` status.
2. **Skills Prompt Overhead**: Total active vs `manualOnly` (`disable-model-invocation: true`) skills, estimated per-session injected tokens, and top high-overhead plugins.
3. **Hooks Schema Check**: List discovered `hooks.json` files and flag any non-native schemas.
4. **Recent Transcript Health**: Average steady-state cache hit rate (`cache_read_tokens / (input_tokens + cache_read_tokens)` excluding turn 1) and any `YELLOW`/`RED`/`LOW_CACHE` conversations.
5. **Actionable Recommendations**: Present concrete suggestions only (never disable plugins or edit files automatically).

## Guardrails

- Strictly read-only: never write, edit, or delete files during an audit.
- Never attempt to read `~/.gemini/config/config.json` (system-protected boundary).
