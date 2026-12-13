---
name: agy-config-backup
description: Create, list, diff, and safely restore configuration snapshots in ~/.gemini/backups/ with SHA-256 verification and protected-file dual-mode handling.
disable-model-invocation: true
---

# Antigravity Config Backup & Restore (`agy-config-backup`)

On-demand snapshot backup and restore skill for `~/.gemini/config/`.

## Scope & Exclusions

- **Included**: `GEMINI.md`, `hooks.json`, `mcp_config.json`, `skills/`, `projects/`, plus `plugins-manifest.json` (installed plugin names & versions only).
- **Excluded**: `brain/`, `conversations/`, `cache/`, `node_modules/`, `.git/`, and plugin bodies.
- **Dual-mode protected files** (`~/.gemini/config/config.json` & `~/.agents/.skill-lock.json`):
  - Inside an agent sandbox, always pass `--skip-protected` (`mode: "sandbox-safe"`).
  - In a regular user terminal, omit `--skip-protected` for a complete snapshot (`mode: "full"`).

## Commands

Resolve script path as `~/.gemini/config/skills/agy-config-backup/scripts/backup.mjs` (PowerShell: `$env:USERPROFILE\.gemini\config\skills\agy-config-backup\scripts\backup.mjs`).

1. **Create snapshot (Agent sandbox-safe)**:
   ```bash
   node ~/.gemini/config/skills/agy-config-backup/scripts/backup.mjs backup --skip-protected
   ```
   *(For a complete backup including `config.json` and `.skill-lock.json`, instruct the user to run the same command without `--skip-protected` in their own terminal.)*

2. **List snapshots**:
   ```bash
   node ~/.gemini/config/skills/agy-config-backup/scripts/backup.mjs list
   ```

3. **Diff live config against a snapshot**:
   ```bash
   node ~/.gemini/config/skills/agy-config-backup/scripts/backup.mjs diff latest --skip-protected
   ```

4. **Safe Restore (Mandatory 2-step confirmation)**:
   - **Step 1 (Preview only, required first)**:
     ```bash
     node ~/.gemini/config/skills/agy-config-backup/scripts/backup.mjs restore <snapshotName> --dry-run --skip-protected
     ```
     Present `toCreate`, `toOverwrite`, and any `skippedProtected` files to the user and wait for explicit confirmation.
   - **Step 2 (Apply only after user confirmation)**:
     ```bash
     node ~/.gemini/config/skills/agy-config-backup/scripts/backup.mjs restore <snapshotName> --apply --skip-protected
     ```
     `--apply` automatically verifies SHA-256 checksums and creates a `pre-restore` snapshot before writing any file. If protected files need restoration, instruct the user to run `restore <snapshotName> --apply` in their own terminal.
