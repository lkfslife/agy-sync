---
name: agy-sync
description: Read-only sync check and confirmation-gated Pull/Push workflow for Antigravity global config (GEMINI.md, hooks.json, custom skills, sidecars) against the agy-sync GitHub repository.
disable-model-invocation: true
---

# Antigravity Multi-Machine Sync (`/agy-sync`)

On-demand sync inspector and **confirmation-gated** Pull/Push workflow for `~/.gemini/config/` and the local `agy-sync` repository.

## Core Guardrails (NEVER Violate)

1. **Read-Only First**: Always inspect live status before proposing any action. Never modify files, run `git pull`, `git commit`, or `git push` automatically.
2. **Distinguish Direction Explicitly**: Always state clearly whether the situation requires:
   - **同步更新（Pull & Apply）**: Remote `origin/main` has newer commits (from another machine) → pull and apply to `~/.gemini/config/`.
   - **同步推送（Collect & Push）**: Local `~/.gemini/config/` or local `agy-sync` repo has changes not yet pushed → collect into `agy-sync`, review diff, commit, and push.
   - **雙向變更（Conflict / Diverged）**: Both remote and local have unmerged changes → STOP, list both sides, and ask the user how to resolve before touching anything.
   - **未納管新 Skill（Unmanaged Skills）**: New folders exist in `~/.gemini/config/skills/` outside `agy-sync/config/skills/` (excluding setup-managed Matt Pocock skills) → list them and ask whether to include them in `agy-sync`.
3. **Mandatory Confirmation**: Present the exact diff/file list and proposed action, then wait for the user's explicit confirmation (e.g., 「確認更新」「確認推送」) before executing any write, pull, or push command.

## Step 1: Run Live Read-Only Status Check

Run the bundled Node.js script with `--status` (forces a live remote check, ignoring the 4-hour hook cooldown):

```powershell
node "$env:USERPROFILE\.gemini\config\skills\agy-sync\scripts\sync-check.mjs" --status
```

*(For machine-readable output, append `--json`.)*

Present a concise summary to the user covering:
- Repo path, current branch, local `HEAD` vs `origin/main`
- Whether remote has new commits (**同步更新**)
- Whether local `~/.gemini/config/` differs from `agy-sync/config/` or repo has uncommitted/unpushed changes (**同步推送**)
- Any unmanaged new skill directories under `~/.gemini/config/skills/`

If everything is synced (`ALL_SYNCED`), report that both machines/remote are aligned and stop.

## Step 2: Execute Only After Explicit User Confirmation

### Case A: 同步更新（Pull Remote → Apply Locally）
Only after the user confirms pulling remote updates:
```powershell
cd "<repoPath>"
git pull --ff-only
powershell -ExecutionPolicy Bypass -File .\setup.ps1 -ConfigOnly
```
*(If the user also wants to update `agy-fast` / `usage-monitor` / `superpowers` / Matt Pocock skills, run `.\setup.ps1` without `-ConfigOnly`.)*

### Case B: 同步推送（Collect Local → Commit & Push）
Only after the user confirms pushing local changes:
1. Copy changed tracked files from `~/.gemini/config/` into `<repoPath>\config\`:
   - `GEMINI.md` → `config\GEMINI.md`
   - `hooks.json` → `config\hooks.json`
   - Each managed skill directory in `config\skills\` (plus any newly approved unmanaged skill directories)
   - Each managed sidecar directory in `config\sidecars\` (note: `sidecar.json` templates in `agy-sync` use `{{HOME_POSIX}}` instead of hardcoded machine usernames)
   - Never copy `.bak.*` backup files or `config.json`.
2. If any newly detected unmanaged Skill was adopted into `config\skills\`, explicitly remind the user and update:
   - `setup.ps1`: add the new skill name to `$expectedSkills`
   - `README.md`: update the skill count, table/list, manual copy array, and slash-command checklist
3. Verify `git status --short` and `git diff --stat` inside `<repoPath>`.
4. Commit with a clear conventional message and push to `origin/main`.
5. Run `node "$env:USERPROFILE\.gemini\config\skills\agy-sync\scripts\sync-check.mjs" --status` to confirm `ALL_SYNCED`.

### Case C: 雙向皆有變更（Diverged / Conflict）
Do NOT run `git pull` or overwrite local files blindly. Show:
- Remote commit summary (`git fetch origin` only if the user approves fetching, or report remote SHA vs local changes)
- Local modified files
Ask the user whether to keep local changes, adopt remote, or inspect file-by-file diffs first.
