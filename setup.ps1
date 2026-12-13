[CmdletBinding()]
param(
    [switch]$WithRipgrep,
    [switch]$SkipPrereqs,
    [switch]$ConfigOnly,
    [switch]$RulesOnly,
    [switch]$VerifyOnly,
    [switch]$CheckSync
)

Set-StrictMode -Version Latest
$ErrorActionPreference = 'Stop'

$ScriptDir = Split-Path -Parent $MyInvocation.MyCommand.Path
$SourceGeminiMd = Join-Path $ScriptDir 'config\GEMINI.md'
$SourceHooksJson = Join-Path $ScriptDir 'config\hooks.json'
$SourceSkillsDir = Join-Path $ScriptDir 'config\skills'
$SourceSidecarsDir = Join-Path $ScriptDir 'config\sidecars'
$GeminiConfigDir = Join-Path $HOME '.gemini\config'
$PluginsDir = Join-Path $GeminiConfigDir 'plugins'
$SkillsDir = Join-Path $GeminiConfigDir 'skills'
$SidecarsDir = Join-Path $GeminiConfigDir 'sidecars'
$TargetGeminiMd = Join-Path $GeminiConfigDir 'GEMINI.md'
$TargetHooksJson = Join-Path $GeminiConfigDir 'hooks.json'

function Write-Section([string]$Title) {
    Write-Host ""
    Write-Host "=== $Title ===" -ForegroundColor Cyan
}

function Refresh-SessionPath {
    $machinePath = [Environment]::GetEnvironmentVariable('Path', 'Machine')
    $userPath = [Environment]::GetEnvironmentVariable('Path', 'User')
    $parts = @()
    if ($machinePath) { $parts += $machinePath }
    if ($userPath) { $parts += $userPath }
    $env:Path = $parts -join ';'
}

function Invoke-Native {
    param(
        [Parameter(Mandatory = $true)][string]$FilePath,
        [string[]]$Arguments = @()
    )
    $prev = $ErrorActionPreference
    $ErrorActionPreference = 'Continue'
    try {
        & $FilePath @Arguments
        $code = $LASTEXITCODE
    } finally {
        $ErrorActionPreference = $prev
    }
    if ($code -ne 0) {
        throw "Command failed (exit $code): $FilePath $($Arguments -join ' ')"
    }
}

function Get-NodeMajorVersion {
    $cmd = Get-Command node -ErrorAction SilentlyContinue
    if (-not $cmd) { return $null }
    $prev = $ErrorActionPreference
    $ErrorActionPreference = 'Continue'
    $ver = (& node -v 2>$null)
    $ErrorActionPreference = $prev
    if ($ver -match '^v(\d+)\.') {
        return [int]$Matches[1]
    }
    return $null
}

function Ensure-WingetPackage([string]$PackageId, [string]$Label) {
    if (-not (Get-Command winget -ErrorAction SilentlyContinue)) {
        throw "winget not found. Please install $Label manually."
    }
    Write-Host "Installing $Label via winget ($PackageId)..." -ForegroundColor Yellow
    Invoke-Native -FilePath 'winget' -Arguments @(
        'install', '-e', '--id', $PackageId,
        '--accept-source-agreements', '--accept-package-agreements'
    )
    Refresh-SessionPath
}

function Sync-GitPlugin([string]$Name, [string]$RepoUrl, [string[]]$CloneArgs) {
    $dest = Join-Path $PluginsDir $Name
    if (Test-Path (Join-Path $dest '.git')) {
        Write-Host "Updating $Name..."
        Invoke-Native -FilePath 'git' -Arguments @('-C', $dest, 'pull', '--ff-only')
    } elseif (Test-Path $dest) {
        Write-Host "Skipping $Name (existing non-git install at $dest)." -ForegroundColor Yellow
    } else {
        Write-Host "Cloning $Name..."
        Invoke-Native -FilePath 'git' -Arguments (@('clone') + $CloneArgs + @($RepoUrl, $dest))
    }
}

function Sync-FileWithBackup([string]$SourcePath, [string]$TargetPath, [string]$Label) {
    if (-not (Test-Path $SourcePath)) {
        throw "Source file not found: $SourcePath"
    }
    $targetParent = Split-Path -Parent $TargetPath
    New-Item -ItemType Directory -Path $targetParent -Force | Out-Null

    if (Test-Path $TargetPath) {
        $srcHash = (Get-FileHash -Algorithm SHA256 -Path $SourcePath).Hash
        $dstHash = (Get-FileHash -Algorithm SHA256 -Path $TargetPath).Hash
        if ($srcHash -eq $dstHash) {
            Write-Host "[OK] $Label is already up to date ($TargetPath)" -ForegroundColor Green
            return
        }
        $stamp = Get-Date -Format 'yyyyMMdd-HHmmss'
        $backup = "$TargetPath.bak.$stamp"
        Copy-Item -Path $TargetPath -Destination $backup -Force
        Write-Host "Backed up existing $Label to $backup" -ForegroundColor Yellow
    }

    Copy-Item -Path $SourcePath -Destination $TargetPath -Force
    Write-Host "[OK] Synced $Label -> $TargetPath" -ForegroundColor Green
}

function Sync-TemplateFileWithBackup([string]$SourcePath, [string]$TargetPath, [string]$Label) {
    if (-not (Test-Path $SourcePath)) {
        throw "Source file not found: $SourcePath"
    }
    $targetParent = Split-Path -Parent $TargetPath
    New-Item -ItemType Directory -Path $targetParent -Force | Out-Null

    $utf8NoBom = [System.Text.UTF8Encoding]::new($false)
    $homePosix = $HOME.Replace('\', '/')
    $expanded = [System.IO.File]::ReadAllText($SourcePath, $utf8NoBom).Replace('{{HOME_POSIX}}', $homePosix)
    $expectedBytes = $utf8NoBom.GetBytes($expanded)
    $sha256 = [System.Security.Cryptography.SHA256]::Create()
    try {
        $srcHash = ([BitConverter]::ToString($sha256.ComputeHash($expectedBytes))).Replace('-', '')
    } finally {
        $sha256.Dispose()
    }

    if (Test-Path $TargetPath) {
        $dstHash = (Get-FileHash -Algorithm SHA256 -Path $TargetPath).Hash
        if ($srcHash -eq $dstHash) {
            Write-Host "[OK] $Label is already up to date ($TargetPath)" -ForegroundColor Green
            return
        }
        $stamp = Get-Date -Format 'yyyyMMdd-HHmmss'
        $backup = "$TargetPath.bak.$stamp"
        Copy-Item -Path $TargetPath -Destination $backup -Force
        Write-Host "Backed up existing $Label to $backup" -ForegroundColor Yellow
    }

    [System.IO.File]::WriteAllText($TargetPath, $expanded, $utf8NoBom)
    Write-Host "[OK] Synced $Label -> $TargetPath" -ForegroundColor Green
}

function Sync-Rules {
    Write-Section "Sync Global GEMINI.md, hooks.json, Custom Skills & Sidecars"
    Sync-FileWithBackup -SourcePath $SourceGeminiMd -TargetPath $TargetGeminiMd -Label 'GEMINI.md'

    if (Test-Path $SourceHooksJson) {
        Sync-FileWithBackup -SourcePath $SourceHooksJson -TargetPath $TargetHooksJson -Label 'hooks.json'
    }

    if (Test-Path $SourceSkillsDir) {
        $skillDirs = Get-ChildItem -Path $SourceSkillsDir -Directory
        foreach ($dir in $skillDirs) {
            $files = Get-ChildItem -Path $dir.FullName -File -Recurse
            foreach ($f in $files) {
                $relPath = $f.FullName.Substring($SourceSkillsDir.Length).TrimStart('\', '/')
                $destPath = Join-Path $SkillsDir $relPath
                Sync-FileWithBackup -SourcePath $f.FullName -TargetPath $destPath -Label "skill:$($relPath.Replace('\', '/'))"
            }
        }
    }

    if (Test-Path $SourceSidecarsDir) {
        $sidecarDirs = Get-ChildItem -Path $SourceSidecarsDir -Directory
        foreach ($dir in $sidecarDirs) {
            $files = Get-ChildItem -Path $dir.FullName -File -Recurse
            foreach ($f in $files) {
                $relPath = $f.FullName.Substring($SourceSidecarsDir.Length).TrimStart('\', '/')
                $destPath = Join-Path $SidecarsDir $relPath
                $label = "sidecar:$($relPath.Replace('\', '/'))"
                if ($f.Extension -eq '.json') {
                    Sync-TemplateFileWithBackup -SourcePath $f.FullName -TargetPath $destPath -Label $label
                } else {
                    Sync-FileWithBackup -SourcePath $f.FullName -TargetPath $destPath -Label $label
                }
            }
        }
    }
}

function Run-Verification {
    Write-Section "Verification"
    Refresh-SessionPath
    $issues = 0

    $nodeMajor = Get-NodeMajorVersion
    if ($nodeMajor -and $nodeMajor -ge 20) {
        Write-Host ("[OK]     Node.js: " + (& node -v)) -ForegroundColor Green
    } else {
        Write-Host "[FAIL]   Node.js >= 20 not found" -ForegroundColor Red
        $issues++
    }

    if (Get-Command git -ErrorAction SilentlyContinue) {
        Write-Host ("[OK]     Git: " + (& git --version)) -ForegroundColor Green
    } else {
        Write-Host "[FAIL]   Git not found" -ForegroundColor Red
        $issues++
    }

    if (Get-Command rg -ErrorAction SilentlyContinue) {
        $rgVer = (& rg --version | Select-Object -First 1)
        Write-Host "[OK]     ripgrep: $rgVer" -ForegroundColor Green
    } else {
        Write-Host "[INFO]   ripgrep not installed (agy-fast uses Node.js fallback)" -ForegroundColor DarkGray
    }

    $pluginChecks = @(
        @{ Name = 'agy-fast';      Manifests = @('plugin.json');                       Required = $true },
        @{ Name = 'usage-monitor'; Manifests = @('plugin.json');                       Required = $true },
        @{ Name = 'superpowers';   Manifests = @('.antigravity-plugin\plugin.json', 'plugin.json'); Required = $true },
        @{ Name = 'egm';           Manifests = @('plugin.json');                       Required = $false },
        @{ Name = 'gemini-api';    Manifests = @('plugin.json');                       Required = $false }
    )

    foreach ($p in $pluginChecks) {
        $dir = Join-Path $PluginsDir $p.Name
        $manifest = $null
        foreach ($rel in $p.Manifests) {
            $cand = Join-Path $dir $rel
            if (Test-Path $cand) { $manifest = $cand; break }
        }
        if ($manifest) {
            $ver = (Get-Content $manifest -Raw | ConvertFrom-Json).version
            Write-Host "[OK]     Plugin $($p.Name) (v$ver)" -ForegroundColor Green
        } elseif ($p.Required) {
            Write-Host "[FAIL]   Plugin $($p.Name) missing in $PluginsDir" -ForegroundColor Red
            $issues++
        } else {
            Write-Host "[MANUAL] Plugin $($p.Name) not installed yet (install via Antigravity Marketplace)" -ForegroundColor Yellow
        }
    }

    $expectedSkills = @(
        'grill-me', 'grilling', 'tdd', 'diagnosing-bugs',
        'feature-audit', 'blast-radius', 'pitfall',
        'agy-config-backup', 'agy-context-guard', 'agy-env-audit', 'agy-sync',
        'mobile-design', 'impeccable', 'web-design-guidelines'
    )
    foreach ($s in $expectedSkills) {
        $skillFile = Join-Path (Join-Path $SkillsDir $s) 'SKILL.md'
        if (Test-Path $skillFile) {
            Write-Host "[OK]     Skill $s" -ForegroundColor Green
        } else {
            Write-Host "[FAIL]   Skill $s missing ($skillFile)" -ForegroundColor Red
            $issues++
        }
    }

    if (Test-Path $TargetGeminiMd) {
        $bytes = (Get-Item $TargetGeminiMd).Length
        Write-Host "[OK]     Global GEMINI.md ($bytes bytes)" -ForegroundColor Green
    } else {
        Write-Host "[FAIL]   Global GEMINI.md missing ($TargetGeminiMd)" -ForegroundColor Red
        $issues++
    }

    if (Test-Path $TargetHooksJson) {
        try {
            $null = Get-Content $TargetHooksJson -Raw | ConvertFrom-Json
            $guardHook = Join-Path $SkillsDir 'agy-context-guard\scripts\guard-hook.mjs'
            $syncHook = Join-Path $SkillsDir 'agy-sync\scripts\sync-check.mjs'
            if ((Test-Path $guardHook) -and (Test-Path $syncHook)) {
                Write-Host "[OK]     Global hooks.json (valid JSON + guard-hook.mjs & sync-check.mjs present)" -ForegroundColor Green
            } else {
                if (-not (Test-Path $guardHook)) {
                    Write-Host "[FAIL]   hooks.json present, but guard-hook.mjs missing ($guardHook)" -ForegroundColor Red
                    $issues++
                }
                if (-not (Test-Path $syncHook)) {
                    Write-Host "[FAIL]   hooks.json present, but sync-check.mjs missing ($syncHook)" -ForegroundColor Red
                    $issues++
                }
            }
        } catch {
            Write-Host "[FAIL]   Global hooks.json is not valid JSON ($TargetHooksJson)" -ForegroundColor Red
            $issues++
        }
    } else {
        Write-Host "[FAIL]   Global hooks.json missing ($TargetHooksJson)" -ForegroundColor Red
        $issues++
    }

    $weeklySidecarDir = Join-Path $SidecarsDir 'weekly-update-check'
    $weeklySidecarJson = Join-Path $weeklySidecarDir 'sidecar.json'
    $weeklyCheckScript = Join-Path $weeklySidecarDir 'check-updates.mjs'
    if ((Test-Path $weeklySidecarJson) -and (Test-Path $weeklyCheckScript)) {
        try {
            $rawSidecar = [System.IO.File]::ReadAllText($weeklySidecarJson, [System.Text.UTF8Encoding]::new($false))
            if ($rawSidecar -match '\{\{HOME_POSIX\}\}') {
                Write-Host "[FAIL]   Sidecar weekly-update-check/sidecar.json still contains unexpanded {{HOME_POSIX}}" -ForegroundColor Red
                $issues++
            } else {
                $null = $rawSidecar | ConvertFrom-Json
                Write-Host "[OK]     Sidecar weekly-update-check (valid JSON + check-updates.mjs present)" -ForegroundColor Green
            }
        } catch {
            Write-Host "[FAIL]   Sidecar weekly-update-check/sidecar.json is not valid JSON ($weeklySidecarJson)" -ForegroundColor Red
            $issues++
        }
    } else {
        Write-Host "[FAIL]   Sidecar weekly-update-check missing in $weeklySidecarDir" -ForegroundColor Red
        $issues++
    }

    $telemetry = [Environment]::GetEnvironmentVariable('SUPERPOWERS_DISABLE_TELEMETRY', 'User')
    if ($telemetry -eq '1') {
        Write-Host "[OK]     SUPERPOWERS_DISABLE_TELEMETRY=1 (User)" -ForegroundColor Green
    } else {
        Write-Host "[WARN]   SUPERPOWERS_DISABLE_TELEMETRY is not set to 1" -ForegroundColor Yellow
    }

    $agyDoctor = Join-Path $PluginsDir 'agy-fast\scripts\install.mjs'
    if ((Test-Path $agyDoctor) -and $nodeMajor -and $nodeMajor -ge 20) {
        Write-Host ""
        Write-Host "--- agy-fast doctor ---" -ForegroundColor DarkCyan
        $prev = $ErrorActionPreference
        $ErrorActionPreference = 'Continue'
        & node $agyDoctor doctor
        $docCode = $LASTEXITCODE
        $ErrorActionPreference = $prev
        if ($docCode -ne 0) {
            Write-Host "[FAIL]   agy-fast doctor exited with $docCode" -ForegroundColor Red
            $issues++
        }
    }

    Write-Host ""
    if ($issues -eq 0) {
        Write-Host "All automated checks passed." -ForegroundColor Green
    } else {
        Write-Host "Verification finished with $issues issue(s)." -ForegroundColor Red
    }

    Write-Host ""
    Write-Host "Next steps in Antigravity UI (on a new machine):" -ForegroundColor Cyan
    Write-Host "  1. Install 'Elephant-Goldfish Model (egm)' and 'Gemini API (gemini-api)' from Antigravity Marketplace."
    Write-Host "  2. Open Customizations -> Installed and ensure agy-fast, usage-monitor, superpowers, egm, gemini-api are enabled."
    Write-Host "  3. Click 'One-Click Relaunch' on the usage-monitor banner (adds --remote-debugging-port=0 to shortcuts)."
    Write-Host "  4. Fully restart Antigravity once via the Desktop or Start Menu shortcut so env vars and debug port take effect."
    Write-Host "  5. Open Automations Dashboard (sidecar://dashboard) and enable 'Weekly AGY Update Check' if you want weekly Sunday 9:00 AM update reminders."
}

# --- Main ---
Refresh-SessionPath

if ($CheckSync) {
    $syncScript = Join-Path $ScriptDir 'config\skills\agy-sync\scripts\sync-check.mjs'
    if (-not (Test-Path $syncScript)) {
        throw "sync-check.mjs not found at $syncScript"
    }
    Invoke-Native -FilePath 'node' -Arguments @($syncScript, '--status')
    exit 0
}

if ($VerifyOnly) {
    Run-Verification
    exit 0
}

if ($ConfigOnly -or $RulesOnly) {
    Sync-Rules
    Run-Verification
    exit 0
}

if (-not $SkipPrereqs) {
    Write-Section "Step 1: Prerequisites (Node.js >= 20, Git)"
    $nodeMajor = Get-NodeMajorVersion
    if (-not $nodeMajor -or $nodeMajor -lt 20) {
        Ensure-WingetPackage -PackageId 'OpenJS.NodeJS.LTS' -Label 'Node.js LTS'
    } else {
        Write-Host ("[OK] Node.js " + (& node -v) + " already installed.") -ForegroundColor Green
    }

    if (-not (Get-Command git -ErrorAction SilentlyContinue)) {
        Ensure-WingetPackage -PackageId 'Git.Git' -Label 'Git'
    } else {
        Write-Host ("[OK] " + (& git --version) + " already installed.") -ForegroundColor Green
    }

    if ($WithRipgrep -and -not (Get-Command rg -ErrorAction SilentlyContinue)) {
        Ensure-WingetPackage -PackageId 'BurntSushi.ripgrep.MSVC' -Label 'ripgrep'
    }
}

$nodeCheck = Get-NodeMajorVersion
if (-not $nodeCheck -or $nodeCheck -lt 20) {
    throw "Node.js >= 20 is still not available in PATH. Open a new PowerShell window and re-run setup.ps1."
}
if (-not (Get-Command git -ErrorAction SilentlyContinue)) {
    throw "Git is still not available in PATH. Open a new PowerShell window and re-run setup.ps1."
}

New-Item -ItemType Directory -Path $PluginsDir -Force | Out-Null

Write-Section "Step 2: Install agy-fast"
Invoke-Native -FilePath 'npx.cmd' -Arguments @('-y', 'agy-fast', 'install')
Invoke-Native -FilePath 'node' -Arguments @(
    (Join-Path $PluginsDir 'agy-fast\scripts\install.mjs'),
    'config', '--auto-update', 'notify'
)

Write-Section "Step 3: Install usage-monitor"
Sync-GitPlugin -Name 'usage-monitor' `
    -RepoUrl 'https://github.com/yuhuan-dev/antigravity-usage-monitor.git' `
    -CloneArgs @('--filter=blob:none', '--single-branch')

Write-Section "Step 4: Install Matt Pocock Skills (4 selected)"
Invoke-Native -FilePath 'npx.cmd' -Arguments @(
    '-y', 'skills@latest', 'add', 'mattpocock/skills',
    '-g', '-y', '--agent', 'antigravity',
    '--skill', 'grill-me',
    '--skill', 'grilling',
    '--skill', 'tdd',
    '--skill', 'diagnosing-bugs'
)

Write-Section "Step 5: Install Superpowers & Disable Telemetry"
Sync-GitPlugin -Name 'superpowers' `
    -RepoUrl 'https://github.com/obra/superpowers.git' `
    -CloneArgs @('--depth', '1')
[Environment]::SetEnvironmentVariable('SUPERPOWERS_DISABLE_TELEMETRY', '1', 'User')
$env:SUPERPOWERS_DISABLE_TELEMETRY = '1'
Write-Host "[OK] Set SUPERPOWERS_DISABLE_TELEMETRY=1 (User)" -ForegroundColor Green

Sync-Rules
Run-Verification
