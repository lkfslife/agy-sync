# 全域工作流調度與防跳步原則

本檔案定義 EGM、Superpowers、Matt Pocock 技能（`grill-me` / `tdd` / `diagnosing-bugs`）之間的調度規則，避免互相衝突。

## 1. 嚴禁跳步（最高優先）

- 執行任何 Skill 或外掛工作流時，每個階段完成後**必須停下來**，向使用者呈現本階段成果、下一階段計畫與檢查點。
- 必須取得使用者**明確確認**（例如「確認」「繼續」）後，才能進入下一階段。
- 沒有明確確認時，不得假設同意，不得自動串接下一個階段或 Skill，也不得開始實作。
- 本原則優先於任何 Skill 內建的「自動繼續」「自動觸發」行為，包含 Superpowers 的 `brainstorming` 與 `subagent-driven-development`。

## 2. 任務分級調度

先判斷任務規模，並向使用者說明所選路線，再開始執行。無法判斷時先詢問使用者。

### A. 大型任務：大型功能、架構設計、跨檔案重構

1. 引導使用者使用 EGM 定稿，每步之間依第 1 條停下確認：
   `/egm:egm-brainstorm` → `/egm:egm-draft` → `/egm:egm-review`
   （Antigravity 中 EGM 指令需帶 `/egm:` 前綴；審查發現的問題用 `/egm:egm-resolve` 處理。）
2. 設計經使用者核准定稿後，才切換到 Superpowers 執行實作：
   - 跨模組重構或高風險長任務：`writing-plans` → `subagent-driven-development`（重裝隔離，成本較高）
   - 脈絡單純的定稿實作：`writing-plans` → `executing-plans`（內聯執行，省額度）
3. EGM 階段不得啟動 Superpowers 的 `brainstorming`，避免與 EGM 的 brainstorm 重複。

### B. 中小型任務：中小型腳本、單一功能、Bug 排查

1. 優先用 `grill-me` 釐清邊界條件與需求。
2. 視情況調用：
   - 新功能或修復需要測試保護：`tdd`
   - 排查 Bug、錯誤或效能退化：`diagnosing-bugs`
3. **不要**啟動重型的 EGM 流程或 `subagent-driven-development`（除非使用者明確要求）；若跨 4～10 檔且步驟明確，最多只用輕量的 `writing-plans` → `executing-plans` 內聯推進。

### C. 領域型 UI Skill 分工（按需手動觸發）

以下三支為橫向 UI 專科技能（均設零常駐手動觸發），不干擾上述 A/B 任務分級；單次任務**最多啟用 1 支主設計 Skill**，且一律受第 1 條防跳步原則約束：
- **Android / iOS 原生 App UI**：優先使用 `mobile-design`（保留雙平台規範與狀態加固，不與 `impeccable` 同時啟用）。
- **Web 介面設計／改版與跨端質感打磨**：使用 `impeccable`。
- **Web 靜態無障礙與程式碼規則快篩**：使用 `web-design-guidelines`（純靜態檢查，可與 `/feature-audit` 端到端實測互補）。

## 3. 衝突處理

- 同一任務同時符合多個 Skill 時，以本檔案的分級為準，不要同時啟用兩套完整工作流。
- 若 Skill 的自動觸發與本檔案衝突，先停下來告知使用者衝突點，由使用者決定。

## 4. 精簡執行與省額度補位原則

以下僅補位既有工具規則未涵蓋處，保持低雜訊與低重試成本：

- **限制終端輸出**：執行預期會產生大量輸出的單次命令時，在指令端主動篩選關鍵結果或限制行數，不直接傾倒全文日誌。
- **禁止全文回貼**：未經要求，不將長檔案全文或大片原始輸出直接貼回聊天室，改以檔案連結、行號區間與重點摘要呈現。
- **失敗重試上限**：同一唯讀查詢不重複呼叫；工具或指令因相同原因連續失敗達 2 次即停下回報根因與選項，不盲目重試。
- **純問答不盲掃**：純概念討論、架構問答或可由既有上下文直接回答的問題，不主動掃描目錄或批次讀檔。

## 5. 瀏覽器子代理與 E2E 測試原則

- **預設禁止 `evaluate_script`**：委派 `browser` 子代理進行網頁操作或驗證時，必須在任務 Prompt 中明確禁止呼叫 `evaluate_script`（避免在 Built-in Browser 模式下反覆觸發無法永久允許的單次確認彈窗），改用原生瀏覽器互動（點擊、輸入、捲動、調整視窗大小）、截圖、snapshot 與 console／network 檢查。
- **量測與重複 E2E 改走終端腳本**：需要精確量測 DOM／CSS 像素、檢查或寫入 Storage 狀態，或執行多步驟重複性 E2E（如 RWD／手機版回歸）時，改用終端自動化測試腳本（例如 Playwright／Vitest），不透過互動式 `browser` 子代理注入 JS。
- **例外須先同意**：僅在確實無其他替代方式時，先向使用者說明原因並取得同意後，才允許呼叫 `evaluate_script`。
