---
name: feature-audit
description: Audit end-to-end feature completeness by reconciling specs and backend capabilities against frontend UI entry points (catching orphan features and half-wired stubs), running automated tests plus live browser verification, and delivering an evidence-backed acceptance report.
disable-model-invocation: true
---

# Feature Audit (`feature-audit`)

End-to-end feature completeness reconciliation and evidence-backed acceptance testing.

> **Read-only by default**: Do NOT edit application source code during an audit. Surface facts and gaps first; only fix issues after the user explicitly chooses what to address.

## Phase 1 — Feature Inventory & Backend ↔ UI Reconciliation

Map and cross-check three sources of truth in the target project:

1. **Declared scope**: README, specs, or `docs/` feature lists (if present).
2. **Backend / core capabilities**: API routes, workers, domain services, scheduled jobs, and DB migrations.
3. **Frontend UI entry points**: Pages, navigation items, modals, action buttons, and actual API calls wired in the UI.

Reconcile them into a **Feature Ledger** categorizing every discovered capability:

- **End-to-End Wired**: Both backend capability and reachable UI entry point exist.
- **Orphan Backend (`⚠️ 缺 UI 入口`)**: Implemented in backend/domain/API, but no reachable UI entry point (or hidden/unwired).
- **Stub / Unwired UI (`⚠️ UI 半套或假資料`)**: Visible UI exists, but calls mock/static data, dead handlers, or missing backend endpoints.

**Checkpoint 1 (Stop & Confirm)**: Present the Feature Ledger and proposed verification plan (automated test commands + live browser flows + whether a local dev server is required). Wait for user confirmation before running live browser verification, unless the user explicitly asked to run the full audit straight through.

## Phase 2 — Automated Verification Baseline

Run the project's existing automated checks (e.g. `typecheck`, `lint`, unit/domain/worker tests, `build`).

- Keep terminal output compact (summarize pass/fail counts and specific failure lines; do not dump full logs).
- Avoid running `test` (e.g. Vitest) and `build` concurrently when they share output or cache directories; if a parallel check fails with a cache/config error, re-run it isolated before reporting a failure.
- Record exact commands and exit statuses as objective evidence.

## Phase 3 — Live Browser Verification (Web UI Projects)

If the project exposes a web UI:

1. Start the local dev server as a background daemon if not already running (verify target URL/port; do not probe pages via `curl` when browser QA is intended).
2. Delegate live end-to-end UI checks to the built-in **`browser` subagent** (`Model: "flash"` by default) with a concrete checklist derived from the Feature Ledger:
   - Exercise core user journeys end-to-end (create/read/update/delete or key interactive flows).
   - Inspect console errors, failed network requests (4xx/5xx), broken layouts, and empty/stuck states.
   - Respect auth/CAPTCHA boundaries: if manual login or permission setup is required, pause and ask the user to complete it in the browser pane.
3. **Mandatory Cleanup**: Before delivering Phase 4, stop any temporary dev server started for the audit, delete any temporary local auth-bypass file created solely for testing (e.g. `.dev.vars`), and verify `git status` is clean.
4. For features that cannot be executed live (e.g. missing external API keys or credentials), mark them explicitly as `⏭️ 未實測（原因）`. **Never report an untested feature as passing.**

## Phase 4 — Evidence-Backed Acceptance Report

Deliver a structured report (inline for compact projects, or as a markdown artifact for large audits):

1. **Summary Counts**: `✅ 完整可用` / `⚠️ 缺 UI 入口` / `⚠️ UI 半套或假資料` / `❌ 實測失敗` / `⏭️ 未實測`.
2. **Feature Matrix Table**:
   `Feature | Backend/API (links) | UI Entry (links) | Automated Tests | Live Browser QA | Status & Evidence`
3. **Prioritized Gap List**: Concrete orphan features, broken flows, and unverified areas with exact file links and line numbers.
4. **Next-Step Prompt**: Ask the user which gaps to wire up or fix next.
