---
name: agy-context-guard
description: Diagnose conversation context growth, cache hit rate, and Top 5 token-spike turns, and prepare a structured handoff summary before /compact or starting a fresh session.
disable-model-invocation: true
---

# Context & Cache Guard (`agy-context-guard`)

On-demand diagnostic skill paired with the `PostInvocation` hook in `~/.gemini/config/hooks.json`.

## 1. Run Diagnostics

Run the Node.js diagnostic script against the current conversation's `transcript.jsonl` (or omit the path to target the most recently modified transcript):

```bash
node ~/.gemini/config/skills/agy-context-guard/scripts/diagnose.mjs "<transcriptPath>" --top 5
```

- On Windows PowerShell if `~` is not expanded by the caller, use `$env:USERPROFILE\.gemini\config\skills\agy-context-guard\scripts\diagnose.mjs`.
- Pass `--json` if structured output is needed.

## 2. Report Findings

Summarize the output concisely:
- **Context & Cache Status**: Current turn count, cold-start tokens, latest context (`input_tokens + cache_read_tokens`), peak context, and steady-state cache hit rate (excluding turn 1).
- **Top 5 Token-Spike Turns**: Highlight uncached `input_tokens`, attribution (`large_tool_output`, `cache_invalidation`, `model_switch`), and the preceding tool calls (`PrevTools`).

## 3. Generate Pre-Compact Handoff Summary

If context is high or cache is degraded, immediately provide a compact, copy-ready handoff block covering:
- **Goal**: Primary objective of this session.
- **Confirmed Decisions**: Constraints and approved choices.
- **Completed Artifacts / Files**: Paths modified or created and verified checks.
- **Next Steps**: Exact pending actions after `/compact` or in a new session.

## Hook Toggle (Optional)

Automatic in-chat reminders run via `PostInvocation` in `~/.gemini/config/hooks.json` using zero-token `user_markdown` (`systemMessage: ""`). To pause reminders without deleting the setup, set `"enabled": false` under `"agy-context-guard"` in `~/.gemini/config/hooks.json`.
