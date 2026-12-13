# Antigravity 全域工具鏈同步包（Windows 11）

用來在多台 Windows 11 電腦之間同步 Google Antigravity 的「高效能 + 結構化開發」全域工具鏈與工作流規則。

## 內容一覽

| 檔案 | 用途 |
| --- | --- |
| `config/GEMINI.md` | 全域工作流調度、成本檔位、UI 分工與防跳步原則（同步到 `~\.gemini\config\GEMINI.md`） |
| `config/hooks.json` | 相對路徑 Hook 設定（啟用 `agy-context-guard` PostInvocation 與 `agy-sync` SessionStart 唯讀同步提醒，同步到 `~\.gemini\config\hooks.json`） |
| `config/skills/` | 10 支按需手動 Skill（皆設 `disable-model-invocation: true`，0 常駐負擔）：自訂 7 支（`feature-audit`、`blast-radius`、`pitfall`、`agy-config-backup`、`agy-context-guard`、`agy-env-audit`、`agy-sync`）＋ UI 領域 3 支（`mobile-design`、`impeccable`、`web-design-guidelines`） |
| `config/sidecars/` | 排程自動化 Sidecar 範本（`weekly-update-check` 每週日 09:00 唯讀更新檢查排程，自動展開本機 `$HOME` 路徑，紀錄寫入本機 `~\.gemini\config\update-history.md`） |
| `setup.ps1` | Windows 11 一鍵安裝、更新與驗證腳本 |
| `setup.sh` | Linux／Antigravity 雲端沙盒精簡同步腳本（僅同步規則、跨平台 Skills 與 Superpowers，排除 Windows／桌機專用項目） |

> **刻意排除**：各機獨立的 `config.json`（與本機憑證／環境狀態相關）及下載之原生二進位檔不納入同步。

會自動安裝與配置的項目：
- **前置環境**：Node.js LTS（≥ 20）、Git（可選加裝 `ripgrep`）
- **底層加速與監控**：`agy-fast`（自動更新設為 `notify`）、`usage-monitor`
- **分級開發工作流**：Matt Pocock 指定 4 項技能（`grill-me`、`grilling`、`tdd`、`diagnosing-bugs`）、`Superpowers`（已關閉遙測 `SUPERPOWERS_DISABLE_TELEMETRY=1`）
- **自訂設定與領域 Skills**：`GEMINI.md`、`hooks.json`、10 支按需 Skills 與排程 Sidecar（若原檔內容不同會自動備份成 `.bak.<時間戳>`）

---

## 一、在新電腦還原（Windows 11）

1. 先安裝 Google Antigravity Desktop 並登入帳號。
2. 開啟 PowerShell（若還沒裝 Git，可先跑 `winget install -e --id Git.Git` 後重開 PowerShell），clone 此 repo 並執行腳本：

```powershell
git clone https://github.com/lkfslife/agy-sync.git "$HOME\agy-sync"
cd "$HOME\agy-sync"
powershell -ExecutionPolicy Bypass -File .\setup.ps1
```

> 預設使用 `-ExecutionPolicy Bypass` 僅對當次執行生效，無須修改系統安全原則。

### 常用參數

| 指令 | 說明 |
| --- | --- |
| `powershell -ExecutionPolicy Bypass -File .\setup.ps1` | 完整安裝 / 更新外掛、技能、`GEMINI.md`、`hooks.json` 與自訂 Skills，並執行驗證 |
| `... .\setup.ps1 -WithRipgrep` | 同上，額外透過 `winget` 安裝 `ripgrep` 加速 `agy-fast` 搜尋 |
| `... .\setup.ps1 -ConfigOnly` | 只同步 `GEMINI.md`、`hooks.json`、10 支按需 Skills 與 `config/sidecars/`（`-RulesOnly` 仍保留為別名；桌機 `git pull` 後用這個最快） |
| `... .\setup.ps1 -CheckSync` | 強制即時唯讀比對遠端 `origin/main`、本機 `~/.gemini/config/` 與未納管新 Skill（不修改任何檔案） |
| `... .\setup.ps1 -VerifyOnly` | 只做唯讀健康檢查，不修改任何檔案 |
| `... .\setup.ps1 -SkipPrereqs` | 略過 Node.js / Git 的 `winget` 檢查 |

---

## 二、在新電腦 Antigravity 介面補做的 5 步

1. 到 **Marketplace** 安裝官方外掛 **Elephant-Goldfish Model (`egm`)** 與 **Gemini API (`gemini-api`)**（其餘如 `google-antigravity-sdk` 等外掛依實際需求再按需加裝即可）。
2. 到 **Customizations → Installed**，確認 `agy-fast`、`usage-monitor`、`superpowers`、`egm`、`gemini-api` 皆為啟用狀態（若有使用多代理協作，一併確認內建 `swarm` 已啟用）。
3. 點擊 `usage-monitor` 橫幅的 **One-Click Relaunch**（會自動為桌面與開始選單捷徑加上 `--remote-debugging-port=0`）。
4. 完全關閉 Antigravity，改從**桌面或開始選單捷徑**重新開啟一次，讓環境變數與 debug port 生效。
5. 到 **Automations** 面板開啟 **`Weekly AGY Update Check`**，啟用每週日 09:00 唯讀更新檢查提醒。

> 若 `usage-monitor` 面板內有自訂欄位或主題，可在舊電腦的面板 **Preferences** 匯出 JSON，再於新電腦匯入。

---

## 三、日後多機同步規則與自訂 Skills

開新對話時 `SessionStart` Hook 會靜默檢查本機差異（每次即時）與 GitHub 遠端版本（每 4 小時冷卻一次）；完全一致時 0 輸出，偵測到差異或未納管新 Skill 時只顯示提醒，**一律等你確認才動手**。

在對話中直接輸入 `/agy-sync`（或在 PowerShell 跑 `.\setup.ps1 -CheckSync`）即可強制即時檢查並依確認走「同步更新」或「同步推送」；若需在 PowerShell 手動操作：

```powershell
# 1. 把更新後的 GEMINI.md、hooks.json 與 10 支按需 Skills 同步回 repo 並推送
Copy-Item "$HOME\.gemini\config\GEMINI.md" ".\config\GEMINI.md" -Force
Copy-Item "$HOME\.gemini\config\hooks.json" ".\config\hooks.json" -Force
foreach ($s in @('feature-audit','blast-radius','pitfall','agy-config-backup','agy-context-guard','agy-env-audit','agy-sync','mobile-design','impeccable','web-design-guidelines')) {
  Remove-Item ".\config\skills\$s" -Recurse -Force -ErrorAction SilentlyContinue
  Copy-Item "$HOME\.gemini\config\skills\$s" ".\config\skills\$s" -Recurse -Force
}
git add config/
git commit -m "chore: sync global rules, hooks, and skills"
git push
```

到另一台電腦（如桌機）拉取並套用：

```powershell
cd "$HOME\agy-sync"
git pull --ff-only
powershell -ExecutionPolicy Bypass -File .\setup.ps1 -ConfigOnly
```

---

## 四、新電腦自檢 Prompt

重開 Antigravity 後，開一個新對話貼上以下內容驗證：

```text
請做一次「全域工具鏈載入自檢」。只做唯讀檢查，不要安裝、修改或修復任何東西，也不要啟動任何 Skill 工作流。

1. 全域規則：你的 context 裡有沒有「全域工作流調度與防跳步原則」？說出來源路徑與第 1、2 條摘要。
2. Skills：確認 grilling、tdd、diagnosing-bugs，以及 Superpowers（using-superpowers、brainstorming、writing-plans、subagent-driven-development、test-driven-development、systematic-debugging）是否皆在可用清單中。
3. MCP：確認 agy-fast_fast（5 工具）、usage-monitor_host 與 gemini-api_gemini-api-docs（gemini_search_docs / gemini_get_doc）是否可用，並實際呼叫一次 batch_search。
4. 推演（不執行）：寫批次重新命名腳本、查 API 偶發 500、設計多租戶權限系統，各走哪條路線與第一步？
```

另外手動在輸入框輸入 `/egm:`、`/grill-me`、`/agy-sync`、`/feature-audit`、`/blast-radius`、`/pitfall`、`/mobile-design`、`/impeccable`、`/web-design-guidelines` 確認斜線指令補全正常，並確認標題列出現 `usage-monitor` 膠囊。

---

## 五、Linux / Antigravity 雲端沙盒還原（`setup.sh`）

在純 Linux 環境或 Antigravity Web 雲端沙盒（電腦關機時直接於雲端開發）可使用精簡版 `setup.sh`：

- **包含**：`GEMINI.md` 規則、6 支跨平台 Skills（`feature-audit`、`blast-radius`、`pitfall`、`mobile-design`、`impeccable`、`web-design-guidelines`）、Matt Pocock 4 支 Skills 與 `Superpowers`。
- **刻意排除**：`agy-fast`、`usage-monitor`、`sidecars/`、`hooks.json` 與桌機維運 Skills（`agy-sync`、`agy-env-audit`、`agy-config-backup`、`agy-context-guard`）。

### 常用執行方式

```bash
# 1. 一行遠端執行（寫入 ~/.gemini/config/）
curl -fsSL https://raw.githubusercontent.com/lkfslife/agy-sync/main/setup.sh | bash

# 2. 或先 clone 再執行
git clone --depth 1 https://github.com/lkfslife/agy-sync.git /tmp/agy-sync
bash /tmp/agy-sync/setup.sh
```

| 參數 | 說明 |
| --- | --- |
| `--config-only` | 僅同步規則與 6 支自有跨平台 Skills（略過 Matt Pocock skills 與 Superpowers） |
| `--with-egm` | 選配加裝 `Elephant-Goldfish Model (egm)` 外掛（雲端沙盒官方標註為部分支援，建議按需開啟測試） |
| `--workspace [DIR]` | 改為安裝到 `<DIR>/.agents/`（規則寫入 `.agents/rules/user-workflow.md`，不覆蓋專案既有的 `GEMINI.md`） |
