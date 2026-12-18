# 3.7.0 介面遷移清單

搭配 [Rust 改寫計畫](rust-migration.zh-TW.md) 使用。以 [主視窗 preload](../../src/preload/preload.js) 和 [系統匣 preload](../../src/preload/tray.js) 的實際呼叫名稱為準。每次遷移應記錄新命令、輸入輸出、可呼叫的視窗、錯誤及對應測試。以下為待驗收範圍。

4.0 Beta 保留此版 73 個介面名稱，另加 `profile:audit` 與 `preview:open`。`analyze:removeProjects` 已改為先檢閱、再使用一次性憑證。以下記錄 3.7.0 的基準。Tauri 預覽只提供[單獨授權的命令](../../desktop/capabilities/main.json)，未接管清理與解除安裝。

Beta 2 加入 Tauri 唯讀 `inventory` 命令。只接受 `apps` 與 `cache`，不接收路徑或執行指令。快取寫入程式只連結到獨立的 Rust 輔助程式，Tauri 視窗沒有清理權限。

## 主視窗的 58 個請求

| 功能 | 既有請求 | 遷移與驗收 |
| --- | --- | --- |
| 主視窗基礎 | `settings:get`、`i18n:catalogues` | 預覽版使用獨立設定目錄，驗證系統語言、明暗主題和減少動態效果。 |
| 目錄分析與控制 | `analyze:pickFolder`、`analyze:drives`、`analyze:start`、`analyze:subtree`、`analyze:pause`、`analyze:cancel`、`analyze:duplicates` | 預覽版由後端核准根目錄，後續只收工作及節點識別碼，取消後忽略遲到的進度。 |
| 快照與歷史 | `analyze:recall`、`analyze:compare`、`history:pending`、`history:series`、`growth:read`、`history:cleans`、`report:preview` | 預覽版讀取測試副本。相同磁碟及根目錄才能比較。歷史結果不取得操作權限。 |
| 容量與狀態 | `scan`、`scan:detail`、`restart-risk`、`vhdx:inside` | 預覽版先做本機掃描。僅使用已知發行版做 VHDX 診斷，不允許從介面傳任意命令。 |
| AI 分析 | `ai:scan`、`ai:cancel`、`ai:compare` | 預覽版尊重排除目錄，重複模型與共用權重不變成清理候選。 |
| 應用程式盤點 | `apps:list`、`apps:icons`、`apps:orphans`、`apps:locks`、`apps:scan`、`apps:recovery` | 測試版先驗證清單和圖示。列出程式可能會更新復原清冊，預覽版必須停用此寫入。 |
| 同時包含查詢與動作 | `diagnostic`、`ai:config`、`storage:watch`、`dev:updates` | 轉接前拆開讀寫。診斷預覽、資料夾查詢及軟體查詢不附帶外送、變更設定或升級權限。 |
| Windows 互動 | `shell:reveal`、`shell:openUrl`、`clipboard:copy`、`open-logs`、`apps:reveal`、`apps:settings` | 只由使用者操作觸發，目的地受限，不能從系統匣直接呼叫。 |
| 使用者資料變更 | `settings:set`、`analyze:rename`、`report:save` | 測試版先驗證寫入中斷、同名報表、取消選擇位置、結束後重新啟動。 |
| 復原與檔案移動 | `apps:recover`、`apps:recycle`、`analyze:trash` | 先通過舊清冊和保留副本測試，再接通移動。回收筒與隔離區均不計作已釋出容量。 |
| 一般清理與永久移除 | `clean`、`ai:clean`、`analyze:removeProjects` | 先比對只讀決策。使舊工作失效，拒絕過期、已取消、未確認或含重複識別碼的請求。 |
| 應用程式操作 | `apps:uninstall`、`apps:force`、`apps:queue`、`apps:stop` | 測試版驗證原廠卸載、占用、拒絕提權、部分失敗、停止佇列和登錄還原。 |
| 壓縮與排程 | `compact`、`schedule:get`、`schedule:set` | 候選版驗證獨立確認、重新啟動 Docker、排程路徑與重複執行。 |
| 更新 | `update:status`、`update:check`、`update:install` | 候選版核對舊版升級、簽章、檔案損壞、忙碌中更新及中斷後恢復。 |

## 主視窗的 12 種事件

| 用途 | 既有事件 | 驗收要求 |
| --- | --- | --- |
| 長時間工作 | `scan:stage`、`progress`、`analyze:progress`、`analyze:dupProgress`、`ai:progress`、`apps:progress` | 綁定工作識別碼，事件有序，取消、結束或關閉畫面時解除訂閱。 |
| 內容更新 | `scan-update`、`folders:changed`、`growth:changed` | 只讓較新的結果更新畫面。背景摘要不能取代有效的清理授權。 |
| 桌面事件 | `theme-changed`、`update-available`、`navigate` | 主題偏好優先於系統通知。更新提示不觸發安裝。導覽只接受已知目的地。 |

## 系統匣的 3 個介面

| 方向 | 名稱 | 權限 |
| --- | --- | --- |
| 系統匣請求 | `tray:read` | 只回傳摘要與顯示偏好，不含清理清單。 |
| 系統匣接收 | `tray:state` | 只接收系統匣狀態。 |
| 系統匣送出 | `tray:action` | 保留已核准的導覽或重新掃描請求。不能指定路徑、清理、解除安裝或啟動更新。 |

## 轉接前先處理的差異

- **掃描選取。** 舊介面會傳入路徑清單。新介面讓後端保存路徑與檔案身分，前端只回傳指定工作的項目識別碼。畫面可顯示路徑，顯示值不具授權效力。
- **狀態寫入。** 在預覽版用隔離的設定目錄，測試近期目錄、快照、歷史、更新偏好和應用程式清冊。用檔案差異驗證正式版設定與隔離資料未被修改。
- **相容性測試。** 對任一請求同時比對成功、拒絕、取消和逾時。寫入測試使用各自獨立、內容相同的暫存副本，絕不在正式資料上重播。任何已送出的寫入一旦失去回應，都要先查實際狀態。
- **非視窗入口。** `--auto-clean`、開機啟動、系統通知、原生選單、第二次啟動與更新重新啟動需另測。它們未計入上方 73 個介面。
