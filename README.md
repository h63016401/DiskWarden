# DiskWarden

Windows 磁碟空間回收工具。專門處理 Docker Desktop / WSL2 虛擬磁碟（VHDX）與 Windows 系統垃圾——**看得到、選得動、刪之前先講清楚後果**。

> WSL2 的 VHDX 只會長大不會縮小。你在 Docker 裡刪掉的 100 GB，在 Windows 看起來一點都沒少，因為那些空間只是變成檔案內部的空洞。DiskWarden 把「清 Docker」和「把空洞還給 Windows」這兩件事合成一個流程。

![方案 A 儀表板](design/mockups.html)

---

## 這個工具解決什麼

| 問題 | DiskWarden 的做法 |
|---|---|
| `docker system df` 說可回收 180 GB，但不知道刪了會不會炸 | 每個項目標上**安全／檢閱／危險**三級，寫明後果 |
| 刪完 Docker，C 槽空間卻沒變多 | 偵測 VHDX 檔案大小與實際用量的落差，一鍵壓縮 |
| 怕清理把跑著的容器弄掛 | 清理前檢查每個容器的 restart policy，沒有的會**點名警告** |
| Windows 暫存散在十幾個資料夾 | 一次掃完 13 類垃圾，含休眠檔與 Windows.old |
| 不知道空間什麼時候又要滿 | 系統匣常駐，容量偏低或快取過大時提醒一次 |

---

## 安裝

從 [Releases](../../releases) 下載 `DiskWarden-Setup-1.0.0.exe`，執行即可。

安裝程式不需要系統管理員權限（安裝在使用者目錄）。只有壓縮 VHDX、清理 Windows Update 快取這類動作才會跳 UAC。

### 從原始碼建置

```bash
npm install
npm run dist        # 產出 dist/DiskWarden-Setup-1.0.0.exe
npm start           # 直接執行不打包
```

---

## 安全模型

這是清理工具，所以邊界要寫清楚。

### 絕對不會發生的事

- **不會停止執行中的容器。** 唯一會關 Docker 的動作是 VHDX 壓縮，而且事前會明確告知並要你確認。
- **不會刪掉有掛載的 Volume。** 只有「孤兒 Volume」項目會碰 Volume，它標記為**危險**且預設不勾選。
- **沒有萬用刪除介面。** 每個清理動作都對應一個寫死的 id 與路徑，介面層無法要求主行程刪除任意路徑。
- **VHDX 壓縮不搬動資料。** 它只是把檔案裡的空洞還給 Windows，容器與映像原封不動。

### 三個風險等級

| 等級 | 意思 | 例子 |
|---|---|---|
| 🟢 **安全** | 刪了會自動重建，或本來就是拋棄式 | 建置快取、Temp、縮圖快取、瀏覽器快取 |
| 🟡 **檢閱** | 刪了要重新下載或重建，但不會掉資料 | 未使用的映像、已停止的容器、Prefetch |
| 🔴 **危險** | **資料永久消失** | 孤兒 Volume（可能有資料庫）、Windows.old、休眠檔 |

**所有項目預設都不勾選。** 想清什麼自己挑，或按「只選安全項目」。

### 需要提權的動作

這些會跳一次 UAC，全部集中在同一個提權行程裡完成，不會連環跳：

- 壓縮 VHDX（`Optimize-VHD`，失敗則退回 `diskpart compact vdisk`）
- Windows Update / 傳遞最佳化 / Prefetch 快取
- Windows.old、停用休眠

---

## 掃描範圍

**Docker**：建置快取、未使用映像、已停止容器、孤兒 Volume
**虛擬磁碟**：`docker_data.vhdx` 與所有已註冊 WSL 發行版的 `ext4.vhdx`
**Windows**：使用者／系統 Temp、Windows Update 快取、傳遞最佳化、縮圖快取、錯誤傾印、錯誤回報、Prefetch、資源回收筒、Chrome／Edge 快取、Windows.old、休眠檔

---

## 系統匣常駐

- 每 30 分鐘背景取樣一次（可調）。只讀容量，**不會喚醒 Docker**。
- 圖示與提示會反映剩餘空間；低於 15% 或建置快取超過 20 GB 時通知一次，同樣狀況不重複騷擾。
- 右鍵選單可直接重新掃描、快速清理（僅安全項目）或開主視窗。
- 關閉視窗是縮到系統匣；要完全退出請用系統匣選單的「結束」。

---

## 技術細節

Electron 43 + 原生 Windows API。沒有前端框架，渲染層不碰 Node（`contextIsolation` 開啟，只透過具名 IPC 通道溝通）。

`npm audit` 為零漏洞。相依套件保持在受支援的版本內 —— Electron 的每個大版本只維護約六個月，過期版本不再收安全性修補，而這個工具是常駐在系統匣的，不能用 EOL 的執行環境。

幾個踩過的坑，寫在這裡免得以後再踩：

- **`docker-desktop` 用的是 BusyBox**，`df --output=used` 不支援，要用 POSIX 的 `df -P -k`。
- **`docker.exe` 輸出 UTF-8，`wsl.exe` 輸出 UTF-16LE。** 全域設定 console 編碼會弄壞其中一個。
- **`hiberfil.sys` 對非提權的 .NET API 隱形**，只能從登錄檔的電源設定推算大小。
- **PowerShell 的 `[Math]::Max(0, $x)` 會把 0 推論成 Int32**，超過 2 GB 的位元組數直接溢位。
- **壓縮前必須確認 `wsl --shutdown` 真的完成**，VM 還活著時 VHDX 被鎖住，壓縮會靜默無效。
- **開發版啟動即退出，多半不是程式壞了** —— 是已安裝版正在系統匣佔著 single-instance 鎖。先結束它再跑 `npm start`。

---

## 相關專案

[Shrink-DockerVHD](https://github.com/h63016401/Shrink-DockerVHD) — 同樣功能的 PowerShell 腳本版，適合排程或無介面環境。

---

## 授權

MIT © 志豪（國立中央大學）
