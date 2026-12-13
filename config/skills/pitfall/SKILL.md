---
name: pitfall
description: "Capture a hard-won bug fix, environment gotcha, or recurring project trap from the current session by routing it into the smallest durable guardrail: a regression test, a 1-line project rule, or a concise pitfall note."
disable-model-invocation: true
---

# Pitfall Capture (`pitfall`)

Turn a painful bug, setup trap, or recurring mistake from the current session into the **smallest durable guardrail** so neither you nor future sessions hit it again.

## Procedure

### 1. Distill the Trap
From the recent conversation (or user description), extract three crisp facts:
- **Symptom**: What failed or looked misleading.
- **Root Cause**: Why it actually happened.
- **Verified Fix**: What resolved it.

### 2. Route to the Smallest Durable Guardrail
Recommend **one** primary lane (combine two only when clearly necessary):

- **Lane A — Regression Test / Static Check** *(default for code & business-logic bugs)*:
  Write one minimal targeted test in the project's test suite (or type/lint guard) that catches this exact bug.
- **Lane B — Project-Local Rule (1 line)** *(for recurring AI convention mistakes specific to this repo)*:
  Add a single concise rule to the repository's `AGENTS.md` or `GEMINI.md`. Do NOT pollute global `~/.gemini/config/GEMINI.md` with project-specific quirks.
- **Lane C — Concise Pitfall Note** *(for environment, permissions, CLI, migration, or third-party setup traps that cannot be unit-tested)*:
  Append a 5–8 line entry to `docs/pitfalls.md` (or an existing project troubleshooting doc if one already exists) using this compact format:

  ```markdown
  ### <Short Title> (YYYY-MM-DD)
  - **Symptom**: ...
  - **Root Cause**: ...
  - **Fix**: ...
  ```

### 3. Checkpoint Before Writing (Mandatory)
Present:
1. Recommended lane (`A` / `B` / `C`) and why.
2. Exact target file path.
3. Exact concise draft to be added (keep notes <=10 lines, zero fluff).

Wait for explicit user confirmation before creating or modifying any file.

### 4. Verify
- If Lane A (test) was applied, run the targeted test command and confirm it passes.
- If Lane B or C was applied, confirm the diff is clean and minimal.
