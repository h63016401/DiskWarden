# Windows 發布流程

[Windows CI and release](https://github.com/h63016401/DiskWarden/actions/workflows/windows-release.yml) 在 Windows x64 建置 NSIS 安裝檔。CI 使用 Node.js 22、`npm ci` 和專案的 electron-builder 設定。

| 觸發方式 | 結果 |
| --- | --- |
| 對 `main` 開 PR 或更新 PR | 執行檢查、建置並保留 14 天的 Actions 產物 |
| 推送或合併到 `main` | 測試與打包成功後，若版本尚未發布，建立同一提交的 `v版本號` 標籤和 GitHub Release |
| Actions → Run workflow | 預設只打包。在 `main` 勾選 `publish` 可補發尚未發布的新版本 |

## 4.0 Beta 分支

Beta 2 必須能從 Beta 1 偵測到，同時確認 3.7.0 略過所有測試版。發布後只驗證下載、SHA-256、SHA-512 和安裝交接，攔截測試機的重新啟動。

安裝驗證使用 `windows-2022` 執行器。Server 2025 的 WebView2 自動化連線有[已回報的相容性問題](https://github.com/actions/runner-images/issues/14738)。工作先依 [Microsoft 的部署說明](https://learn.microsoft.com/en-us/microsoft-edge/webview2/concepts/distribution) 檢查 WebView2 版本，缺少時只在 GitHub 託管的 Windows 執行器下載並驗證 Microsoft 安裝程式。打包後與安裝後都必須通過 Tauri 介面測試。

這個分支的主要安裝檔使用 `DiskWarden Beta` 和獨立 app ID。`4.0.0-beta.2` 只允許建立預先發行版。正式版仍走 3.x。不要只改版本號就切換正式通道，請先完成 [4.0 驗收](../docs/roadmap/4.0-beta.zh-TW.md) 並確認正式安裝識別碼、更新器、簽章及資料回退路徑。

工作使用 `native/Cargo.lock` 和 `desktop/Cargo.lock`。`npm run dist` 依序建置 Rust 引擎、Tauri 2 唯讀分析器、獨立 ZIP 和 Beta NSIS 安裝檔。`npm run verify:dist` 會測試打包後的 Tauri 程式和 Electron 介面。託管執行器還會從實際安裝位置驗證兩個執行檔。Tauri ZIP 另存為 Actions 產物，不供 3.x 自動更新使用。

## 發布新版

在準備發版的分支更新 `package.json` 和 `package-lock.json`。例如，正式版修訂可使用 `npm version patch --no-git-tag-version`，測試版可使用 `npm version prerelease --preid=beta --no-git-tag-version`。檢查產生的版本號，將這兩個檔案與程式變更一併提交並推送或合併到 `main`。不需要另外推送標籤。

- 版本如 `2.0.0-beta.1` 會標記為預先發行版。`2.0.0` 這類正式版會成為 Latest。
- 已發布的版本保留原始附件。同版本再次推送時仍會產出 Actions 建置檔。要換掉已發布的程式，請遞增版本。
- 可在 `.github/scripts/notes/v<版本>.md` 寫中英文更新摘要和升級注意事項。發布時會附上安裝檔 SHA-256 和 GitHub 自動產生的變更紀錄。可參考 [3.7.0 正式版](scripts/notes/v3.7.0.md)。
- 如有較新的 `main` 提交，舊建置會跳過發布。標籤指向其他提交或版本落後於最新正式版時，請先檢查版本與提交。不要移動已發布的標籤。
- 建置工作只有讀取權限。只有來自 `main` 的發布工作會用內建 `GITHUB_TOKEN` 取得 `contents: write` 權限，無須存放個人權杖。CI 不會使用本機的手動發布腳本。

## 發布前驗證

GitHub 託管的 Windows 工作會在打包後執行完整測試與打包版檢查，再用 `.github/scripts/test-installer.ps1` 將 NSIS 安裝至隨機測試目錄，核對檔案雜湊、等待已安裝的視窗可回應，最後只關閉該次啟動的程序並解除安裝。此步驟限制在拋棄式執行器，無須在個人電腦執行。

圖示原稿為 `assets/icon.svg`，16 至 32 像素使用 `assets/icon-compact.svg`。執行 `npm run dist` 時會重新產生 ICO 和系統匣用圖。`npm run verify:dist` 會比對主程式和安裝檔內的圖示資源，缺少尺寸或包含舊圖示就會中止發布。

建置機需要 Windows x64 的 Rust stable。`npm run dist` 會依 Cargo.lock 編譯輔助程式，封裝後和實際安裝時都要核對執行檔。`npm run verify:native` 會驗證 Rust 和 Node.js 共用的檔案規則。

在 Windows 上執行 `npm ci`、`npm run dist`、`npm run verify:all` 和 `npm run verify:dist`。最後一項會在隔離的設定檔載入打包後的 `app.asar`，測試中英文介面、應用程式強制移除與殘留檢閱、AI 保護規則、圖表和更新提示。`npm run verify:apps` 使用暫存資料夾與模擬登錄，測試佇列、孤兒目錄、隔離與還原，並在 Windows 驗證 EXE 圖示與占用查詢。`npm run verify:docker` 驗證建置快取的可回收量與總占用分開計算。執行 `node --test .github/scripts/release.test.mjs` 檢查發布規則。

若有調整介面，執行 `npm run shoot` 會用範例資料重新產生 `docs/img` 內的中英文及淺色截圖。應用程式頁只會讀取固定範例程式的本機圖示作為示意，找不到時顯示首字。請同步檢查兩份 README 的圖文。發布前確認版本號、檔名、變更摘要與升級方式一致。

## 檢查下載檔

Release 附有 `DiskWarden-Setup-<版本>.exe`、同名的 `.exe.sha256`、`.exe.blockmap` 和自動更新用的 `latest.yml`。在下載資料夾用 PowerShell 執行以下指令，將範例檔名換成實際版本。

```powershell
$file = 'DiskWarden-Setup-3.7.0.exe'
$expected = (Get-Content -LiteralPath "$file.sha256" -Raw).Split(' ')[0]
(Get-FileHash -LiteralPath $file -Algorithm SHA256).Hash -eq $expected
```

結果為 `True` 表示檔案雜湊相符。此流程沒有配置 Windows Authenticode 簽章。
