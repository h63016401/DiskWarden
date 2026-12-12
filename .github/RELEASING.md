# Windows 發布流程

[Windows CI and release](https://github.com/h63016401/DiskWarden/actions/workflows/windows-release.yml) 在 Windows x64 建置 NSIS 安裝檔。CI 使用 Node.js 22、`npm ci` 和專案的 electron-builder 設定。

| 觸發方式 | 結果 |
| --- | --- |
| 對 `main` 開 PR 或更新 PR | 執行檢查、建置並保留 14 天的 Actions 產物 |
| 推送或合併到 `main` | 測試與打包成功後，若版本尚未發布，建立同一提交的 `v版本號` 標籤和 GitHub Release |
| Actions → Run workflow | 預設只打包。在 `main` 勾選 `publish` 可補發尚未發布的新版本 |

## 發布新版

在準備發版的分支更新 `package.json` 和 `package-lock.json`。例如，正式版修訂可使用 `npm version patch --no-git-tag-version`，測試版可使用 `npm version prerelease --preid=beta --no-git-tag-version`。檢查產生的版本號，將這兩個檔案與程式變更一併提交並推送或合併到 `main`。不需要另外推送標籤。

- 版本如 `2.0.0-beta.1` 會標記為預先發行版。`2.0.0` 這類正式版會成為 Latest。
- 已發布的版本保留原始附件。同版本再次推送時仍會產出 Actions 建置檔。要換掉已發布的程式，請遞增版本。
- 如有較新的 `main` 提交，舊建置會跳過發布。標籤指向其他提交或版本落後於最新正式版時，請先檢查版本與提交。不要移動已發布的標籤。
- 建置工作只有讀取權限。只有來自 `main` 的發布工作會用內建 `GITHUB_TOKEN` 取得 `contents: write` 權限，無須存放個人權杖。CI 不會使用本機的手動發布腳本。

## 檢查下載檔

Release 附有 `DiskWarden-Setup-<版本>.exe`、同名的 `.exe.sha256`、`.exe.blockmap` 和自動更新用的 `latest.yml`。在下載資料夾用 PowerShell 執行以下指令，將範例檔名換成實際版本。

```powershell
$file = 'DiskWarden-Setup-2.0.0-beta.1.exe'
$expected = (Get-Content -LiteralPath "$file.sha256" -Raw).Split(' ')[0]
(Get-FileHash -LiteralPath $file -Algorithm SHA256).Hash -eq $expected
```

結果為 `True` 表示檔案雜湊相符。此流程沒有配置 Windows Authenticode 簽章。
