---
name: blast-radius
description: Read-only pre-change impact analysis before modifying shared core logic, API contracts, or database schemas. Maps affected callers, UI consumers, migrations, and test coverage gaps.
disable-model-invocation: true
---

# Blast Radius (`blast-radius`)

Fast, read-only impact check before modifying shared core logic, API contracts, or database schemas (e.g. D1 tables/columns, shared domain calculators, auth/permission middleware).

> **Strict Read-Only**: Never edit files or run destructive commands during this skill.

## Input

Target symbol, file, API endpoint, DB table/column, or planned change description. If the user did not specify what they plan to change, ask one concise clarifying question first.

## Procedure

1. **Inspect Source Contract**: Read the target definition (schema/migration, shared module, or API handler) to confirm exact inputs, outputs, types, and invariants.
2. **Trace Impact Surface** (pack parallel queries into one `batch_search` where possible):
   - **DB / Migrations / Queries**: Schema files, migrations, raw SQL column references, seed scripts.
   - **Backend / Core Callers**: Direct and transitive callers across routes, workers, services, and jobs.
   - **Frontend / UI Consumers**: API clients, shared types, forms, state stores, and UI components.
   - **Config / Docs**: Environment templates, wrangler/build configs, or spec docs that reference the contract.
3. **Check Test Coverage**: Identify which affected paths already have automated tests and call out **untested blind spots**.

## Output Format (Concise Impact Card)

1. **Risk Level**: `Low` / `Medium` / `High` + 1-sentence reason (e.g. breaking schema change, shared calculation).
2. **Affected Surface**: Grouped bullet list (`DB & Migrations`, `Backend & API`, `Frontend & UI`, `Tests`) with clickable file links and line ranges.
3. **Blind Spots & Pre-Edit Checklist**:
   - Backward-compatibility or migration gotchas (e.g. existing rows, nullable defaults).
   - Affected callers lacking test coverage.
   - Exact verification commands to run after making the edit.

Stop after presenting the impact card and wait for user confirmation before starting any edits.
