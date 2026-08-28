# DiskWarden

[English](README.md) · **繁體中文**

回收 Docker Desktop / WSL2 虛擬磁碟與 Windows 系統垃圾佔用的空間，並常駐系統匣在空間吃緊前先提醒你。

> WSL2 的 VHDX 只會長大不會縮小。你在 Docker 裡刪掉 100 GB 映像，Windows 看到的磁碟用量卻一點沒變 —— 因為那些空間只是變成檔案**內部**的空洞。DiskWarden 把「清 Docker」與「把空洞還給 Windows」這兩件事合成一個流程。

![總覽](docs/img/overview.png)

---

## 這個工具解決什麼

| 問題 | DiskWarden 的做法 |
|---|---|
| `docker system df` 說可回收 180 GB，但不知道刪了會不會炸 | 每個項目標上**安全／檢閱／危險**三級，並寫明後果 |
| 清完 Docker，可用空間卻沒變多 | 偵測 VHDX 檔案大小與實際用量的落差，一鍵壓縮 |
| 怕清理把跑著的容器弄掛 | 事前檢查每個容器的 restart policy，**沒設定的會被點名** |
| Windows 垃圾散在十幾個資料夾 | 一次掃完 13 類，含休眠檔與 `Windows.old` |
| 不知道空間什麼時候又要滿 | 常駐系統匣、記錄趨勢，跨越門檻時提醒一次 |

---

## 安裝

從 [Releases](../../releases) 下載 `DiskWarden-Setup-1.0.0.exe` 執行即可。

安裝程式不需要系統管理員權限（安裝在使用者目錄）。只有特定動作（壓縮 VHDX、清 Windows Update 快取）才會跳 UAC。

> **SmartScreen 提示：** 安裝檔沒有程式碼簽章，第一次執行 Windows 會顯示「Windows 已保護您的電腦」。點**其他資訊 → 仍要執行**即可。程式碼簽章憑證一年要價數百美元，對免費工具來說不太划算。

### 從原始碼建置

```bash
npm install
npm run dist        # 產出 dist/DiskWarden-Setup-1.0.0.exe
npm start           # 不打包直接執行
```

---

## 安全模型

這是清理工具，所以邊界要寫清楚。

### 絕對不會發生的事

- **不會停止執行中的容器。** 唯一會動到 Docker 生命週期的是 VHDX 壓縮，而且事前明確告知並要你確認。
- **不會刪掉有掛載的 Volume。** 只有「孤兒 Volume」項目會碰 Volume，它標記為**危險**且預設不勾選。
- **沒有萬用刪除介面。** 每個動作對應寫死的 id 與路徑，介面層無法要求主行程刪除任意位置。
- **壓縮不搬動資料。** 它只是把檔案裡的空洞還給 Windows，容器與映像原封不動。

### 三個風險等級

| 等級 | 意思 | 例子 |
|---|---|---|
| 🟢 **安全** | 會自動重建，或本來就是拋棄式 | 建置快取、Temp、縮圖快取、瀏覽器快取 |
| 🟡 **檢閱** | 要重新下載或重建，但不會掉資料 | 未使用的映像、已停止的容器、Prefetch |
| 🔴 **危險** | **資料永久消失** | 孤兒 Volume（可能有資料庫）、`Windows.old`、休眠檔 |

**所有項目預設都不勾選。** 想清什麼自己挑，或按「只選安全項目」。

![確認對話框](docs/img/confirm.png)

確認視窗會逐項列出將處理的內容、標明不可復原的項目；壓縮時還會回報執行中的容器是否都能自動回來。

---

## 掃描範圍

### Docker

![Docker 分頁](docs/img/docker.png)

建置快取、未使用映像、已停止容器、孤兒 Volume —— 數字直接讀 `docker system df`，是精確位元組而非估算。虛擬磁碟涵蓋 `docker_data.vhdx` 與所有已註冊 WSL 發行版的 `ext4.vhdx`，每項都顯示檔案大小與實際用量，可回收的空洞一目了然。

### Windows

![Windows 垃圾分頁](docs/img/windows.png)

使用者／系統 Temp、Windows Update 快取、傳遞最佳化、縮圖快取、錯誤傾印、錯誤回報、Prefetch、資源回收筒、Chrome 與 Edge 快取、`Windows.old`、`hiberfil.sys`。

---

## 系統匣常駐

- 每 30 分鐘取樣一次（可調）。只讀容量，**不會喚醒 Docker**。
- 匣圖示依剩餘空間變色：正常靛藍、低於 15% 琥珀、低於 7% 紅。
- 空間偏低或建置快取超過門檻時提醒一次，同樣狀況不會重複騷擾。
- 右鍵可直接重新掃描、執行安全項目快速清理，或開啟主視窗。
- 關閉視窗是縮到系統匣；要完全退出請用系統匣選單的「結束」。

![設定](docs/img/settings.png)

---

## 語言

DiskWarden 提供**繁體中文**與**英文**，首次啟動會跟隨 Windows 顯示語言。可在「設定 → 顯示語言」更改，切換即時生效，不必重開程式，也不用重新掃描。

最後這點是刻意的設計而非細節：掃描器跨 IPC 傳回的是訊息 **key**，不是翻譯好的句子。如果傳回的是成品文字，光是換個語言就得重跑一次掃描 —— 好幾秒的 Docker 與檔案系統操作 —— 只為了把一份根本沒變的清單換個標籤。

要新增語言，只需在 `src/shared/i18n.js` 加一份語言包，其他地方都不用動；`npm run verify:i18n` 會驅動執行中的程式，檢查兩種語言都正常顯示、沒有露出 raw key、也沒有殘留前一個語言的字串。

---

## 技術細節

Electron 43 加上原生 Windows API。沒有前端框架，渲染層不碰 Node（開啟 `contextIsolation`，只透過小面積的具名 IPC 溝通）。

`npm audit` 為零漏洞。相依套件保持在受支援版本 —— Electron 每個大版本只維護約六個月，不該讓 EOL 的執行環境長駐在使用者的系統匣裡。

以下是花時間才查出來的坑，記下來免得重踩：

- **`docker-desktop` 用的是 BusyBox**，其 `df` 不支援 `--output=used`，要改用 POSIX 的 `df -P -k`。
- **`docker.exe` 輸出 UTF-8，`wsl.exe` 輸出 UTF-16LE。** 全域設定 console 編碼會弄壞另一個 —— 曾導致 22 個執行中容器被讀成 1 個。
- **`hiberfil.sys` 對非提權的 .NET API 隱形**，只能從登錄檔的電源設定推算大小。
- **PowerShell 的 `[Math]::Max(0, $x)` 會把 0 推論成 Int32**，超過 2 GB 的位元組數直接溢位。
- **壓縮前務必確認 `wsl --shutdown` 真的完成**，VM 還活著時 VHDX 被鎖住，壓縮會靜默無效。
- **CSP 的 `style-src` 要加 `'self'`**，否則外部樣式表被擋，整個介面會沒有樣式。
- **HTML 的 `[hidden]` 在 CSS 優先權輸給 `display: grid`**，先前導致所有對話框開機就全部顯示，要補 `.overlay[hidden]{display:none}`。
- **開發版啟動即退出多半不是壞掉** —— 是已安裝版佔著 single-instance 鎖，先結束它即可。

---

## 相關專案

[Shrink-DockerVHD](https://github.com/h63016401/Shrink-DockerVHD) —— 同樣的 VHDX 壓縮功能，PowerShell 腳本版，適合排程或無介面環境。

---

## 授權

MIT © 志豪（國立中央大學）
