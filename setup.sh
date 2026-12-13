#!/usr/bin/env bash
set -euo pipefail

REPO_URL="https://github.com/lkfslife/agy-sync.git"
CONFIG_ONLY=0
WITH_EGM=0
WORKSPACE_MODE=0
WORKSPACE_DIR=""

PORTABLE_SKILLS=(
  "feature-audit"
  "blast-radius"
  "pitfall"
  "mobile-design"
  "impeccable"
  "web-design-guidelines"
)

MATT_POCOCK_SKILLS=(
  "grill-me"
  "grilling"
  "tdd"
  "diagnosing-bugs"
)

TEMP_DIRS=()

cleanup() {
  local d
  for d in "${TEMP_DIRS[@]:-}"; do
    if [[ -n "$d" && -d "$d" ]]; then
      rm -rf "$d"
    fi
  done
}
trap cleanup EXIT

usage() {
  cat <<'EOF'
Usage: setup.sh [OPTIONS]

Lightweight Linux / Antigravity Cloud Sandbox bootstrap for agy-sync.
Syncs portable rules (GEMINI.md), 6 cross-platform skills, Matt Pocock skills,
and Superpowers, while excluding Windows/desktop-only components (agy-fast,
usage-monitor, sidecars, hooks.json, and machine-maintenance skills).

Options:
  --config-only         Only sync GEMINI.md and the 6 portable custom skills
                        (skip Matt Pocock skills and Superpowers).
  --with-egm            Also install Elephant-Goldfish Model (egm) plugin
                        (experimental in cloud sandboxes; official cloud support
                        is partial).
  --workspace [DIR]     Install into <DIR>/.agents/ instead of ~/.gemini/config/
                        (defaults to current directory '.' if DIR is omitted).
                        Writes rules to .agents/rules/user-workflow.md without
                        overwriting project GEMINI.md.
  --repo-url <URL>      Override agy-sync git clone URL for curl-pipe mode.
  -h, --help            Show this help message and exit.
EOF
}

log_section() {
  printf '\n=== %s ===\n' "$1"
}

require_cmd() {
  if ! command -v "$1" >/dev/null 2>&1; then
    printf '[FAIL] Required command not found: %s\n' "$1" >&2
    exit 1
  fi
}

while [[ $# -gt 0 ]]; do
  case "$1" in
    --config-only)
      CONFIG_ONLY=1
      shift
      ;;
    --with-egm)
      WITH_EGM=1
      shift
      ;;
    --workspace=*)
      WORKSPACE_MODE=1
      WORKSPACE_DIR="${1#*=}"
      shift
      ;;
    --workspace)
      WORKSPACE_MODE=1
      if [[ $# -ge 2 && "${2}" != -* ]]; then
        WORKSPACE_DIR="$2"
        shift 2
      else
        WORKSPACE_DIR="."
        shift
      fi
      ;;
    --repo-url=*)
      REPO_URL="${1#*=}"
      shift
      ;;
    --repo-url)
      if [[ $# -lt 2 ]]; then
        printf '[FAIL] --repo-url requires an argument\n' >&2
        exit 1
      fi
      REPO_URL="$2"
      shift 2
      ;;
    -h|--help)
      usage
      exit 0
      ;;
    *)
      printf '[FAIL] Unknown option: %s\n' "$1" >&2
      usage >&2
      exit 1
      ;;
  esac
done

SOURCE_DIR=""
SCRIPT_PATH="${BASH_SOURCE[0]:-}"
if [[ -n "$SCRIPT_PATH" && -f "$SCRIPT_PATH" ]]; then
  SCRIPT_DIR="$(cd "$(dirname "$SCRIPT_PATH")" && pwd)"
  if [[ -f "$SCRIPT_DIR/config/GEMINI.md" ]]; then
    SOURCE_DIR="$SCRIPT_DIR"
  fi
fi

if [[ -z "$SOURCE_DIR" ]]; then
  require_cmd git
  CLONE_TMP="$(mktemp -d)"
  TEMP_DIRS+=("$CLONE_TMP")
  log_section "Fetch agy-sync repository"
  printf 'Cloning %s...\n' "$REPO_URL"
  git clone --depth 1 "$REPO_URL" "$CLONE_TMP"
  SOURCE_DIR="$CLONE_TMP"
fi

if [[ ! -f "$SOURCE_DIR/config/GEMINI.md" ]]; then
  printf '[FAIL] Source GEMINI.md not found under %s\n' "$SOURCE_DIR" >&2
  exit 1
fi

if [[ "$WORKSPACE_MODE" -eq 1 ]]; then
  mkdir -p "$WORKSPACE_DIR"
  ABS_WORKSPACE="$(cd "$WORKSPACE_DIR" && pwd)"
  TARGET_ROOT="$ABS_WORKSPACE/.agents"
  RULES_TARGET="$TARGET_ROOT/rules/user-workflow.md"
  SKILLS_DIR="$TARGET_ROOT/skills"
  PLUGINS_DIR="$TARGET_ROOT/plugins"
else
  TARGET_ROOT="$HOME/.gemini/config"
  RULES_TARGET="$TARGET_ROOT/GEMINI.md"
  SKILLS_DIR="$TARGET_ROOT/skills"
  PLUGINS_DIR="$TARGET_ROOT/plugins"
fi

sync_file_with_backup() {
  local src="$1"
  local dest="$2"
  local label="$3"
  local stamp backup

  if [[ ! -f "$src" ]]; then
    printf '[FAIL] Source file not found: %s\n' "$src" >&2
    exit 1
  fi

  mkdir -p "$(dirname "$dest")"

  if [[ -f "$dest" ]]; then
    if cmp -s "$src" "$dest"; then
      printf '[OK] %s is already up to date (%s)\n' "$label" "$dest"
      return 0
    fi
    stamp="$(date +%Y%m%d-%H%M%S)"
    backup="${dest}.bak.${stamp}"
    cp "$dest" "$backup"
    printf 'Backed up existing %s to %s\n' "$label" "$backup"
  fi

  cp "$src" "$dest"
  printf '[OK] Synced %s -> %s\n' "$label" "$dest"
}

sync_workspace_rule_with_backup() {
  local src="$1"
  local dest="$2"
  local tmp_rule
  tmp_rule="$(mktemp)"
  TEMP_DIRS+=("$tmp_rule")
  {
    printf '%s\n' '---'
    printf '%s\n' 'trigger: always_on'
    printf '%s\n\n' '---'
    cat "$src"
  } > "$tmp_rule"
  sync_file_with_backup "$tmp_rule" "$dest" "rules/user-workflow.md"
  rm -f "$tmp_rule"
}

sync_dir_files() {
  local src_dir="$1"
  local dest_dir="$2"
  local label_prefix="$3"
  local file rel

  while IFS= read -r -d '' file; do
    rel="${file#"$src_dir"/}"
    sync_file_with_backup "$file" "$dest_dir/$rel" "${label_prefix}/${rel}"
  done < <(find "$src_dir" -type f -print0 | sort -z)
}

log_section "Sync Rules & Portable Custom Skills"
if [[ "$WORKSPACE_MODE" -eq 1 ]]; then
  sync_workspace_rule_with_backup "$SOURCE_DIR/config/GEMINI.md" "$RULES_TARGET"
else
  sync_file_with_backup "$SOURCE_DIR/config/GEMINI.md" "$RULES_TARGET" "GEMINI.md"
fi

for skill in "${PORTABLE_SKILLS[@]}"; do
  src_skill_dir="$SOURCE_DIR/config/skills/$skill"
  if [[ ! -d "$src_skill_dir" ]]; then
    printf '[WARN] Portable skill source missing: %s\n' "$src_skill_dir"
    continue
  fi
  sync_dir_files "$src_skill_dir" "$SKILLS_DIR/$skill" "skill:${skill}"
done

if [[ "$CONFIG_ONLY" -eq 0 ]]; then
  require_cmd git

  log_section "Sync Matt Pocock Skills (4 selected)"
  MP_TMP="$(mktemp -d)"
  TEMP_DIRS+=("$MP_TMP")
  git clone --depth 1 "https://github.com/mattpocock/skills.git" "$MP_TMP"

  for skill in "${MATT_POCOCK_SKILLS[@]}"; do
    src_mp=""
    found_md="$(find "$MP_TMP" -maxdepth 4 -type f -name 'SKILL.md' -path "*/${skill}/SKILL.md" 2>/dev/null | sort | head -n 1 || true)"
    if [[ -n "$found_md" ]]; then
      src_mp="$(dirname "$found_md")"
    fi
    if [[ -z "$src_mp" ]]; then
      printf '[FAIL] Matt Pocock skill not found in upstream repo: %s\n' "$skill" >&2
      exit 1
    fi
    sync_dir_files "$src_mp" "$SKILLS_DIR/$skill" "skill:${skill}"
  done

  log_section "Sync Superpowers Plugin"
  mkdir -p "$PLUGINS_DIR"
  sp_dest="$PLUGINS_DIR/superpowers"
  if [[ -d "$sp_dest/.git" ]]; then
    printf 'Updating superpowers...\n'
    git -C "$sp_dest" pull --ff-only
  elif [[ -e "$sp_dest" ]]; then
    printf '[WARN] Skipping superpowers (existing non-git install at %s)\n' "$sp_dest"
  else
    printf 'Cloning superpowers...\n'
    git clone --depth 1 "https://github.com/obra/superpowers.git" "$sp_dest"
  fi
  printf 'Tip: export SUPERPOWERS_DISABLE_TELEMETRY=1 in your shell profile if desired.\n'
fi

if [[ "$WITH_EGM" -eq 1 ]]; then
  require_cmd git

  log_section "Sync Elephant-Goldfish Model (egm) Plugin (Experimental in Cloud)"
  mkdir -p "$PLUGINS_DIR"
  egm_dest="$PLUGINS_DIR/egm"
  if [[ -d "$egm_dest/.git" ]]; then
    printf 'Updating egm...\n'
    git -C "$egm_dest" pull --ff-only
  elif [[ -e "$egm_dest" ]]; then
    printf '[WARN] Skipping egm (existing non-git install at %s)\n' "$egm_dest"
  else
    printf 'Cloning egm...\n'
    git clone --depth 1 "https://github.com/google/elephant-goldfish-model.git" "$egm_dest"
  fi
fi

log_section "Verification"
issues=0

if [[ -f "$RULES_TARGET" ]]; then
  printf '[OK]     Rule file present (%s)\n' "$RULES_TARGET"
else
  printf '[FAIL]   Rule file missing (%s)\n' "$RULES_TARGET"
  issues=$((issues + 1))
fi

expected_skills=("${PORTABLE_SKILLS[@]}")
if [[ "$CONFIG_ONLY" -eq 0 ]]; then
  expected_skills+=("${MATT_POCOCK_SKILLS[@]}")
fi

for skill in "${expected_skills[@]}"; do
  skill_md="$SKILLS_DIR/$skill/SKILL.md"
  if [[ -f "$skill_md" ]]; then
    printf '[OK]     Skill %s\n' "$skill"
  else
    printf '[FAIL]   Skill %s missing (%s)\n' "$skill" "$skill_md"
    issues=$((issues + 1))
  fi
done

if [[ "$CONFIG_ONLY" -eq 0 ]]; then
  if [[ -f "$PLUGINS_DIR/superpowers/.antigravity-plugin/plugin.json" || -f "$PLUGINS_DIR/superpowers/plugin.json" ]]; then
    printf '[OK]     Plugin superpowers\n'
  else
    printf '[FAIL]   Plugin superpowers manifest missing in %s/superpowers\n' "$PLUGINS_DIR"
    issues=$((issues + 1))
  fi
fi

if [[ "$WITH_EGM" -eq 1 ]]; then
  if [[ -f "$PLUGINS_DIR/egm/plugin.json" ]]; then
    printf '[OK]     Plugin egm\n'
  else
    printf '[FAIL]   Plugin egm manifest missing in %s/egm\n' "$PLUGINS_DIR"
    issues=$((issues + 1))
  fi
fi

printf '\n'
if [[ "$issues" -eq 0 ]]; then
  printf 'All Linux / Cloud Sandbox checks passed.\n'
else
  printf 'Verification finished with %d issue(s).\n' "$issues" >&2
  exit 1
fi
