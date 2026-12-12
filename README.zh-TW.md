# DiskWarden

[English](README.md) · **繁體中文**　|　**2.0.0 正式版** · Windows x64

找出 Windows 磁碟空間花在哪裡，從同一個視窗檢閱 Docker 與 WSL、開發環境、Windows 暫存檔和 AI 工具資料。

**[下載 Windows 安裝檔](https://github.com/h63016401/DiskWarden/releases/download/v2.0.0/DiskWarden-Setup-2.0.0.exe)** · [版本說明與 SHA-256](https://github.com/h63016401/DiskWarden/releases/tag/v2.0.0) · [安裝與更新](#安裝與更新) · [AI 空間管理](#ai-空間管理) · [空間分析](#空間分析)

![2.0 總覽。左側是導覽列，右側依序顯示可回收空間、近 30 天趨勢與四類空間來源](docs/img/overview.png)

上圖的 AI 資料共佔 **61.6 GB**，其中只有 **3.74 GB** 是可清理的工具快取。圓環顯示各類「預估可回收」的占比。下方表格另列「佔用空間」，方便判斷哪些資料需要回到原工具管理。本文截圖均使用 2.0 介面與範例資料。

## 第一次使用

1. **等候掃描。** 開啟後會自動盤點。按「重新掃描」可查看五個階段的進度，按「在背景執行」可先回主畫面。掃描本身不會刪除檔案。
2. **選擇來源。** 移到圓環或圖例上查看數值，點圖例或表格列開啟該類明細。想跨分類檢閱，可按「檢閱全部一般清理項目」。
3. **確認影響。** 一般清單預設不勾選。先用「只選安全項目」，逐項確認後按清理按鈕。若包含虛擬磁碟，請先儲存 Docker 與 WSL 裡的工作。AI 快取要在獨立頁面確認。
4. **看實際結果。** 在「歷史與監控」比對清理紀錄與可用空間。其他程式同時寫入檔案、Docker 共用層和虛擬磁碟都可能影響實際回收量。

[查看背景掃描畫面](docs/img/light/progress.png) · [查看淺色總覽](docs/img/light/overview.png)

## 安裝與更新

| 目前使用的版本 | 升級方式 |
| --- | --- |
| 第一次使用或 1.x | 下載並執行 `DiskWarden-Setup-2.0.0.exe`。1.x 需手動升級這一次。 |
| 已安裝 2.0.0 Beta 2 | 開啟「設定 → 立即檢查」，收到正式版提示後按「更新並重新啟動」。 |
| 已安裝 2.0.0 正式版 | 後續只提示更新的正式版。預設在啟動後及每天查詢 GitHub，可在「設定 → 檢查更新」關閉。 |

![從 Beta 2 升級至正式版的示例。視窗上方顯示開啟發版頁及更新並重新啟動](docs/img/update.png)

按下更新後才會下載。程式會核對版本、檔名、大小、SHA-512 和 GitHub 公布的 SHA-256，等待目前的掃描與清理完成，再執行安裝並重啟。若驗證失敗，可按「重試更新」。若只有「開啟發版頁」，請從該頁下載安裝檔。

> 安裝檔目前沒有 Windows 程式碼簽章，SmartScreen 可能顯示警告。請從本專案的 [GitHub Releases](https://github.com/h63016401/DiskWarden/releases) 下載，並依照[驗證步驟](.github/RELEASING.md#檢查下載檔)核對 SHA-256。預設安裝在使用者目錄。壓縮虛擬磁碟和部分系統清理會要求系統管理員權限。

## AI 空間管理

![AI 工具快取。Cursor 和 Windsurf 可勾選，對話、快照及待檢閱項目顯示鎖頭](docs/img/ai.png)

進入「AI 空間管理 → AI 掃描範圍」，可加入模型目錄與要檢查的專案，或排除特定目錄。排除規則只套用於 AI 掃描。盤點在本機執行，每輪最多檢查 60,000 個項目。若畫面提示結果不完整，請縮小範圍再掃描。

| 分頁 | 可以做什麼 | 清理限制 |
| --- | --- | --- |
| 工具快取 | 按「詳細資訊」查看原始位置、列出原因和影響。可查看 Cursor、Windsurf、Codex、Claude Code、Gemini CLI 與 Antigravity 的相關資料。 | 僅允許清除 Cursor、Windsurf 已核對的 Chromium 快取資料和索引。對話、快照、工作區與記錄檔無法勾選。 |
| 本機模型 | 盤點 Ollama、LM Studio、Hugging Face、ComfyUI、Stable Diffusion 等目錄，查看大型權重、Ollama 標籤及疑似未完成的下載。 | 只供檢閱與定位。請用原工具管理模型。 |
| 專案殘留 | 對指定專案檢查測試輸出、暫存腳本與 Git 工作樹。可定位、忽略，或從掃描範圍還原已忽略項目。 | 檔名和 Git 狀態只是線索，無法證明由 AI 產生。修改時間也無法判定最後使用時間。 |
| 重複資料 | 按「完整比對」讀取同大小的候選模型或測試輸出，以 SHA-256 核對內容。硬連結共用的空間只計一次。 | 只顯示比對結果。此分頁不提供刪除。 |

**清除 AI 快取前，請先關閉對應工具。** 在「工具快取」按「只看安全項目」，勾選後按「檢閱並清理」。確認後會永久移除核對通過的快取，工具下次啟動時會重建。每次掃描只允許清理一批，超過 30 分鐘需重新掃描。快速清理和每週排程均排除 AI 項目。一般清理目標若涵蓋指定的模型或專案目錄，該次掃描會略過整個項目。

## 一般清理與風險

| 等級 | 確認前要注意什麼 |
| --- | --- |
| 安全 | 多為可重建的快取與暫存資料。下一次建置或安裝可能需要重新下載。虛擬磁碟壓縮仍會暫停 Docker 與 WSL。 |
| 檢閱 | 先確認是否仍需使用，尤其是已停止容器的可寫入層、離線建置套件及資源回收筒中的檔案。 |
| 危險 | 孤兒 Volume 可能存有資料庫，移除 `Windows.old` 會影響回復舊版 Windows，清除休眠檔會停用休眠。請先確認備份。 |

### Docker 與 WSL

![Docker 與 WSL 頁面，依項目顯示大小、風險和虛擬磁碟內部用量入口](docs/img/docker.png)

刪除映像後，WSL2 虛擬磁碟裡可能已經有可用空間，Windows 看到的 VHDX 檔案卻仍然很大。先檢閱建置快取、未使用映像、已停止容器與孤兒 Volume，再評估是否壓縮虛擬磁碟。

- 未使用映像可逐一選取，大小以該映像獨有的層估算。移除時不強制刪除已被容器使用的映像。
- 支援的虛擬磁碟會顯示「查看內部用量」，可查看掛載點下最大的一批資料夾。
- 壓縮會暫時關閉 Docker 與 WSL。確認視窗會提示哪些容器未設定自動重啟。請先儲存工作，完成後檢查服務是否已恢復。[查看確認視窗](docs/img/confirm.png)

### Windows 清理與開發環境

**Windows 清理**涵蓋使用者及系統暫存檔、Windows Update、傳遞最佳化、縮圖、錯誤傾印與回報、Prefetch、資源回收筒、Chrome／Edge 快取、GPU 著色器快取、`Windows.old` 和休眠檔。[查看 Windows 清理畫面](docs/img/windows.png)

**開發環境**獨立列出 npm、Yarn、pnpm、pip、uv、NuGet、Gradle、Maven、Cargo、Go 和 VS Code 快取。若近期需要離線建置，請保留相依套件與模組快取。

## 空間分析

按「選擇資料夾」或「掃描整顆磁碟」。點選圖表或右側清單可逐層深入，沿路徑列返回上層。可在檔案總管開啟目前位置，或複製路徑。

| 放射狀圖 | 矩形樹狀圖 |
| --- | --- |
| [![放射狀圖顯示多層資料夾](docs/img/analyze.png)](docs/img/analyze.png) | [![矩形面積代表各子資料夾的容量](docs/img/treemap.png)](docs/img/treemap.png) |
| 從內向外追蹤不同層級。 | 比較同一層各資料夾的大小。 |

同一次掃描可查看「資料夾」、「大檔案」、「類型」、「專案」、「變化」和「重複」。再掃一次相同路徑，「變化」會列出前兩層資料夾增減的容量。

- **專案**會找出 `node_modules`、`.venv`、`.next`、`__pycache__` 等可重建目錄。確認後會**永久刪除**，請先確定可以重建。
- **重複**會先依大小與檔案開頭篩選，再比對完整內容。每組保留第一份，選取的其他副本會移入**資源回收筒**。AI 空間管理的同名功能僅供檢閱。[查看重複檔案畫面](docs/img/duplicates.png)

## 歷史與監控

![近 30 天可用空間、清理次數、清理紀錄與可清理容量增幅](docs/img/history.png)

上圖近 30 天共清出 **81 GB**，可用空間淨增加 **34 GB**。前者加總清理紀錄，後者比較首尾兩次取樣，期間新增的檔案也會影響差額。下方保留最近 12 筆清理紀錄。

- 左鍵點系統匣圖示可查看容量、重新掃描、開啟一般清理或檢閱 AI 快取。關閉主視窗後仍會常駐，右鍵選「結束 DiskWarden」可完全退出。
- 預設每 30 分鐘取樣一次。背景取樣只讀取容量，不會喚醒 Docker。可在設定調整取樣間隔、可用空間與建置快取的通知門檻。
- 啟用「每週自動清理」後，Windows 工作排程器會在每週日 03:00 處理不需系統管理員權限的一般安全項目。結果會寫入 `auto-clean.log`。

## 外觀與操作

![設定頁，包含語言、外觀、減少動態效果、警示、每週清理和更新](docs/img/settings.png)

在「設定」即時切換繁體中文與英文、淺色與深色，或跟隨 Windows。總覽會動態顯示數值與趨勢，詳細資訊會從側邊滑入。開啟「減少動態效果」可略過轉場與數字動畫，也會套用系統的減少動態效果偏好。

[淺色設定](docs/img/light/settings.png) · [淺色空間分析](docs/img/light/analyze.png)

## 建置與測試

使用 Windows x64 與 Node.js 22。開發模式以 `npm start` 啟動，若安裝版已常駐，請先從系統匣結束。專案使用 Electron 43，主行程處理磁碟操作，介面透過隔離的 preload API 要求指定操作。

```powershell
npm ci
npm run dist
npm run verify:dist
npm run verify:all
```

`npm run dist` 只在本機建立 `dist/DiskWarden-Setup-2.0.0.exe`。`verify:dist` 會在隔離設定檔載入打包後的介面。`verify:all` 包含 AI 保護規則、更新、虛擬磁碟壓縮、視覺、語言、分析及桌面流程。可單獨執行 `npm run verify:updates`，它會測試下載與驗證並攔截最後的安裝重啟。執行 `npm run shoot` 可用範例資料重建本頁截圖。

<details>
<summary>個別測試與開發注意事項</summary>

| 以 `npm run` 執行 | 驗證範圍 |
| --- | --- |
| `verify:ai`、`verify:updates` | 快取清理條件、路徑保護、過期掃描、更新頻道與損壞的下載檔 |
| `verify:compact`、`verify:compact-ui` | PowerShell 路徑跳脫、提權進度與狀態訊息 |
| `verify:catalogue`、`verify:i18n`、`verify:theme` | 翻譯鍵值、佔位符、即時切換語言與對比度 |
| `verify:analyze`、`verify:sunburst`、`verify:asar` | 深層資料夾、圖形幾何與 Electron 環境下的封存檔大小 |
| `verify:overview`、`verify:desktop` | 空間來源、系統匣、鍵盤操作、動畫偏好、AI 檢閱與更新提示 |

- Docker 的 UTF-8 與 WSL 的 UTF-16LE 輸出需分開解碼。Docker Desktop 內的 BusyBox 支援 `df -P -k`。
- 開啟 VHDX 前要確認 WSL 已完成關閉。PowerShell 計算位元組時請使用 64 位元整數。
- 新增語言時需一併更新 `src/shared/i18n.js` 和 `src/shared/desktop-i18n.js`。本機測試紀錄可能包含路徑與實際掃描結果，請使用範例資料產生公開截圖。

</details>

[GitHub Actions 發布流程](.github/RELEASING.md) · [PowerShell 版 Shrink-DockerVHD](https://github.com/h63016401/Shrink-DockerVHD) · [介面圖示授權](assets/ui/LICENSE)

MIT © 志豪（國立中央大學）
