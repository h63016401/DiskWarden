# <img src="assets/icon.svg" width="44" height="44" alt=""> DiskWarden

**English** · [繁體中文](README.zh-TW.md)　|　**3.7.0 stable** · **4.0 Beta 2 pre-release** · Windows x64

Find out where your disk space went. Review Docker and WSL disks, developer caches, Windows files and local AI storage in one desktop app. Uninstall programs and check the files they leave behind.

**[Download 3.7.0 stable](https://github.com/h63016401/DiskWarden/releases/download/v3.7.0/DiskWarden-Setup-3.7.0.exe)** · [Release notes and SHA-256](https://github.com/h63016401/DiskWarden/releases/tag/v3.7.0) · [Cleanup help](#when-cleanup-stops-after-a-scan) · [Install and update](#install-and-update) · [Uninstall and leftovers](#uninstall-and-leftovers) · [AI storage](#ai-storage) · [Growth alerts](#activity-and-tray) · [Disk usage](#disk-usage)

**[Download 4.0 Beta 2](https://github.com/h63016401/DiskWarden/releases/download/v4.0.0-beta.2/DiskWarden-Setup-4.0.0-beta.2.exe)** · [Pre-release notes and SHA-256](https://github.com/h63016401/DiskWarden/releases/tag/v4.0.0-beta.2) · [Side-by-side installation and safeguards](#try-the-40-beta)

![The 3.x overview shows a segmented bar for reclaimable space, a 30-day free space trend and four storage sources](docs/img/en/overview.png)

In this example, AI tools use **61.6 GiB**. Only **3.74 GiB** of that is eligible for cleanup. The segmented bar shows each source's share of the estimated reclaimable space. Compare **Disk usage** and **Reclaimable** in the table to see which data needs attention in its original app. This overview uses 3.x sample data.

Upgrade directly from 3.3.1 to 3.7.0. The Windows installer includes the Rust helper. Maintainers can review submitted public reports in [GitHub Issues](https://github.com/h63016401/DiskWarden/issues).

## Try the 4.0 beta

**Upgrading from Beta 1?** Choose **Settings → Check now → Update & restart**. Stable 3.7.0 skips this pre-release. Install the beta manually to try it alongside stable. Compare the unsigned installer against the SHA-256 on the release page. Avoid simultaneous cleanup in both apps.

### What looks familiar?

The full app retains the 3.7.0 sidebar, home screen, review dialogs and application icons. Settings adds **Open preview** and **Check 3.x data**. The Tauri preview opens a separate read-only window with a smaller toolbar.

![Beta 1 offers the Beta 2 update above the existing home screen](docs/img/beta/en/update.png)

### New in Beta 2

- **Startup** overlaps a folder scan requested at launch with WebView2 initialization. Inactive lists are built on demand. Median time to the first chart with fresh profiles fell from 404 to 368 ms, still 21.3% slower than the equivalent Electron window. The target is a gap of at most 10%. [Measurements and limitations in Traditional Chinese](docs/roadmap/4.0-beta2.zh-TW.md)
- **Cleanup** uses Rust for final identity checks and removal of reviewed files in Chrome, Edge, GPU, npm, Yarn, pip, uv, NuGet HTTP and Go build caches. Changed, linked, busy and unverifiable files stay in place. Rescan after an interruption. The app never replays an interrupted delete.
- **Installed apps** uses the native Windows inventory first, with an independent registration check before removal. The full app can fall back to the previous reader if the native query fails.
- **Tauri preview** adds cache sizes and file counts, plus app search by name or publisher and filters for running status and installation scope. Usage and Windows size estimates can differ from reclaimable space. Use the full app for cleanup and uninstall.

![Read-only cache totals and measurement filters](docs/img/beta/en/caches.png)

![App inventory with search, running status and example programs](docs/img/beta/en/applications.png)

| Build | What to use it for | How to run it |
| --- | --- | --- |
| DiskWarden Beta 4.0.0-beta.2 | Full cleanup, application management, AI tools, Docker and WSL | Use `DiskWarden-Setup-4.0.0-beta.2.exe`. The Electron window uses the Rust engine. Settings and recovery storage are separate. Login startup is off by default. |
| DiskWarden Preview 4.0.0-alpha.2 | Read-only Tauri 2 analysis, caches, apps, duplicates and snapshots | Choose **Settings → Open preview** in the beta or extract the entire preview ZIP and run `diskwarden-preview.exe`. WebView2 is required. Snapshots last until exit. |

**Send to tray** releases the idle WebView. Click the tray icon to recreate the window with the current analysis and snapshots. The app keeps the window in memory during ongoing work or if the session is too large to suspend.

![The WebView2 preview shows a treemap with changes between two local sample scans](docs/img/beta/en/tauri.png)

### Beta safeguards

- Project removal records the selected files and checks their identity again after confirmation. Changes, repositories, links or incomplete inventories block removal of affected data. Only confirmed files and empty directories are removed. **Confirmed project removal is permanent.**
- Standard cleanup requires matching decisions from the Rust and JavaScript reviewers. Each review is single-use. The beta avoids creating a second weekly task when a 3.x schedule already exists.
- **Settings → Check 3.x data** inspects local settings, history, tracked folders, snapshots and encrypted recovery records. Keep 3.x installed to restore any items it holds. The beta leaves the original profile and recovery files in place.

In this example, one of three selected folders failed review. The confirmation shows only the two remaining folders with their file counts and sizes.

![Project review excludes one folder and shows the two remaining folders before permanent deletion](docs/img/beta/en/project-review.png)

![Preview and compatibility controls in beta settings](docs/img/beta/en/settings.png)

[See an example compatibility result](docs/img/beta/en/compatibility.png) · [Performance results and rollout criteria in Traditional Chinese](docs/roadmap/4.0-beta.zh-TW.md)

## First scan

### Background monitoring in the tray

With the main window hidden, scheduled monitoring uses Rust to count files and bytes in caches and tracked folders. Background summaries cannot authorize cleanup and retain no per-file cleanup list. Reopening the window after a sample triggers a full scan. OneDrive totals distinguish online, local and pinned files using metadata. Partial tracked folders are excluded from growth comparisons.

AI, application, disk analysis and monitoring failures also leave a local diagnostic summary under **Settings → Report a problem**.

### Identify running applications

Apps shows **Running** when an accessible process image is inside the installation directory. Matching stays local. Some protected processes may be invisible. Cleanup still rechecks services, open files and a complete folder inventory. Redirects and offline files block removal.

### Models, projects and Docker

Rust counts shared model weights once by physical identity. Project discovery checks for a sibling Cargo.toml or pom.xml before classifying a target directory as build output. Docker diagnostics distinguish GB from GiB and cap reclaimable build cache at its total size. These checks do not delete models or projects.

### Read-only scanning and duplicate files

Disk usage uses Rust to enumerate local entries and allocated space. Duplicate detection compares the first 64 KiB, then hashes matching candidates with SHA-256. It skips hard links and cloud files that require downloading. Before moving files to the Recycle Bin, the app still verifies each selection and at least one independent unselected copy. The original scanner remains available if the native helper cannot start.

### What gets attached to a report?

DiskWarden keeps up to eight events in memory until you exit. The timeline shows scans, measurements, confirmations, failures and retries in seconds relative to the incident. For example, `cleanup.confirm` followed by `cleanup.partial / locked` means some files could not be accessed after confirmation. **Open GitHub draft** sends the preview to GitHub. Maintainers can read the public issue once you submit it. Please leave out private paths and full logs.

A full scan now queries the system volume, WSL, hibernation and Recycle Bin in one PowerShell process. Windows CI runs the full feature suite and tests installation, startup and removal before release.

### When cleanup stops after a scan

- **A size starting with ≥** means the quick scan reached its limit. Choose **Measure fully** for that item, then select it once measurement finishes. You can still clean other items.
- **If caches change during review**, DiskWarden checks GPU caches, browser caches and user temporary files individually. It removes only unchanged files recorded in the scan. New, changed and inaccessible files stay in place. The results show processed items and skipped files separately.
- **To try again**, close the affected apps and choose **Rescan and review**. Scans expire after 30 minutes. You must confirm again before cleanup starts.
- **Report a problem** is available from error messages, cleanup results and Settings. DiskWarden prepares a local summary of the latest problem in this session. It includes versions, architecture, operation, reason, target categories and counts. It excludes paths, file names, accounts, screenshots and raw logs. Preview or copy it locally. **Open GitHub draft** sends the summary to GitHub. Add steps to reproduce and review before submitting the public issue.

![Measure only the large temporary folder while GPU and Chrome caches remain selectable](docs/img/en/measure.png)

![Cleanup results showing two items processed and five files skipped](docs/img/en/cleanup-result.png)

![Preview the local report before copying it or opening a GitHub draft](docs/img/en/problem.png)

### Review a cleanup

- Overview and reports separate the Windows estimate from Docker's internal space. In the example Docker can reclaim up to 12.1 GiB internally. Only the 13.4 GiB compaction estimate contributes to host savings for this source.
- Open **All suggestions**, go to an item and select it to review the scope, retention and rebuild cost. Confirm compaction separately. Scans expire after 30 minutes.
- Activity separates processed bytes, Recycle Bin and quarantine balances, and the change in available space. Legacy estimates remain in the log. Forecasts skip older scheduled events without drive details.
- Large files and duplicates share a safeguard. Before moving known duplicates, DiskWarden rechecks at least one independent, unselected copy. Content checks skip files that need downloading or have unknown availability.

![Review Docker retention and the cleanup upper bound](docs/img/en/preview.png)

[Browse all suggestions](docs/img/en/advice.png)

### Home, search and reports

- **Overview** pairs estimated savings with the last 30 days of free space. Hover over the segmented bar or focus a source to compare its share. Reduce motion in Settings skips the count, chart and page transitions.
- **Search** with `Ctrl+K` for a page, cleanup item, AI tool, model version or installed app. Use ↑ ↓ to choose, Enter to open and Esc to close. Opening a result only navigates to the item.
- **Personalize suggestions** by preferred source and minimum item size (any, 100 MiB or 1 GiB). Only safe standard items without an administrator requirement and verified AI caches qualify. Review opens details without selecting anything.
- **Report** shows 30-day free space changes, cleanup totals, time to full and the storage breakdown. Export a standalone HTML copy without file names, paths or installed app lists.

![Search Docker across pages, cleanup items and installed applications](docs/img/en/search.png)

[View suggestion preferences](docs/img/en/preferences.png)

![Storage report preview and HTML export](docs/img/en/report.png)

### First cleanup

1. **Wait for the scan.** DiskWarden scans on startup. Choose **Rescan** to see the five stages and **Run in background** to keep browsing. Scans do not delete files.
2. **Choose a source.** Hover over the bar or legend to see its contribution. Click a legend entry or a table row to inspect the details. **Review all standard items** opens the combined list.
3. **Review the impact.** The standard list starts with nothing selected. Try **Select safe only**, review the individual entries, then click **Clean selected**. Save work in Docker and WSL before compacting a virtual disk. AI cache cleanup has its own confirmation.
4. **Check the result.** Compare the cleanup log with free space in **Activity**. Other apps writing files, shared Docker layers and virtual disks can all affect the space you actually get back.

[See the scan in progress](docs/img/light/progress.png) · [Light theme preview](docs/img/light/overview.png) (Traditional Chinese)

## Install and update

| Current version | What to do |
| --- | --- |
| New installation or 1.x | Download and run the installer for the latest stable version. Upgrading from 1.x requires this one manual installation. |
| Older 2.x or 3.x installation | Open **Settings → Check now**. When the stable release appears, select **Update & restart**. |
| Latest stable installed | Future prompts offer stable releases only. Checks run after startup and daily. Turn off automatic checks under **Settings → Check for updates**. |

![An upgrade from 3.3.1 to 3.7.0. The banner offers View release and Update & restart](docs/img/en/update.png)

The installer downloads when you click **Update & restart**. DiskWarden checks the version, filename, size, SHA-512 and GitHub's SHA-256, waits for active scans and cleanup to finish, then installs and restarts. Use **Retry update** if verification fails. If only **View release** is available, download the installer from that page.

> The installer is unsigned. Windows SmartScreen may display a warning. Download it from [this repository's releases](https://github.com/h63016401/DiskWarden/releases). In the download folder, run `Get-FileHash .\DiskWarden-Setup-3.7.0.exe -Algorithm SHA256` in PowerShell and compare the result with the release notes. The default installation is per user. Virtual disk compaction and some system operations require administrator approval.

## Uninstall and leftovers

Open **Apps** to browse Windows desktop apps by estimated size or name. Search by app or publisher. Icons come from local Windows icon resources, Windows Installer or the verified main executable. Initials appear when no icon is available. Check the publisher, version and location before uninstalling.

![Installed apps with local icons and the selected app's details](docs/img/en/apps.png)

1. **Save your work, close the app and back up important files.** Choose **Scan leftovers** for a preview. Folders stay locked while the app is registered.
2. **Try Uninstall first.** DiskWarden scans after the supported vendor uninstaller or Windows Installer exits. If Windows Settings or another wizard opens, finish there and return to **Rescan**. Use Windows Settings for Microsoft Store apps.
3. **Use Force remove only for a broken uninstaller.** This requires a verified, dedicated per-user EXE folder with a matching name directly under `%LOCALAPPDATA%\Programs`. DiskWarden backs up the uninstall entry, quarantines the folder, then removes that specific per-user entry. It never kills processes, removes services or drivers, or sweeps the registry.
4. **Inspect leftovers.** Open the folders in Explorer to check for saved work, settings and account data. Nothing starts selected. Quarantine requires confirmation. Scans expire after ten minutes and the targets are checked again before a move.

![Leftover paths, file counts, sizes and a locked shared folder](docs/img/en/leftovers.png)

### Batch uninstall

Select up to 30 supported apps. Check the names and icons in the queue before confirming. Uninstallers run in selection order. Choose **Stop after this app** to finish early. A cancellation, restart request, remaining registration or other incomplete result stops subsequent actions. Review each app's leftovers individually. The queue never force-removes apps or quarantines files automatically.

![Batch selection and ordered uninstall queue](docs/img/en/batch.png)

### Orphan scan and file locks

Each time the installed list loads, DiskWarden remembers app names, publishers and verified dedicated install paths locally. Later scans can find matching folders after a registration disappears. On first use it also checks the per-user Programs folder. Unregistered software may be portable, so unverified matches are read-only.

Enter an exact app name or pick a folder to use its name. **Find** checks common locations, including dedicated installs and matching folders directly under Roaming, Local, LocalLow and ProgramData or one publisher folder down. Custom paths and other names may be missed. ProgramData, detected shared locations, protected data, links and incomplete scans stay locked.

![Orphan scan distinguishes prior installations from unverified software](docs/img/en/orphans.png)

Click **In use?** to see process names and IDs reported by Windows Restart Manager. DiskWarden checks up to 512 supported files per folder. Long paths and access restrictions may limit results. Save your work, close the listed apps and check again.

![File lock report showing sample count, location, process name and PID](docs/img/en/locks.png)

### Recovery

Recovery shows the original location, timestamp, size, file count and outcome for each quarantined folder. Set reminders to 7, 14 or 30 days. The default is 14 days. **Expiry never deletes data automatically.** Quarantine and the Recycle Bin still occupy space. Recycle folders you no longer need, then empty the bin to release space.

![Recovery shows space still occupied, due dates and restore or recycle actions](docs/img/en/recovery.png)

- Recovery covers force-removed folders and quarantined leftovers from this version. It cannot undo vendor uninstallers, AI or standard cleanup, or removals made by earlier versions.
- Existing paths, changed contents or a reinstalled app can block restoration. Restore settings before the install folder if both were quarantined. DiskWarden also attempts to restore the backed-up uninstall entry. You may need to reinstall if that fails.
- The quarantine lives in `%LOCALAPPDATA%\DiskWarden-Recovery`. Windows protects the encrypted index and registration backups. Quarantined files retain their original contents. Moves must stay on one volume. Avoid editing or deleting this folder manually.

## AI storage

### Which versions still use these weights?

Open an Ollama or Hugging Face store under **Models** and choose **Simulate removal**. Select versions to compare their logical total with savings after deduplicating physical files. Expand a shared group to see remaining owners. In the example, 7.40 GiB of the selected 9.20 GiB is still referenced, leaving an estimated 1.80 GiB.

- The list shows 100 versions. The calculation includes references outside this list. Incomplete scans, external hard links or unsupported layouts can prevent an estimate. Simulation is read-only. Use the original tool to remove a model.
- Download remnants show the last change and an activity hint. Select one to locate it. Even files unchanged for seven days may still be needed.
- **Usage by tool** breaks down worktrees, logs and SQLite, models, conversations and snapshots, and other files.

![Version simulation and remaining references](docs/img/en/simulate.png)

![Usage by tool and data type](docs/img/en/aiusage.png)

### Model versions and shared weights

Open an Ollama or Hugging Face store under **Models** to compare tags or snapshots. Each version includes shared files in its size. Store totals count each file once. The largest 100 versions are shown with resolved references only. Partial downloads appear first in the file list. Check that transfers have stopped in the original app.

**Tool caches** shows metadata for Codex SQLite logs and transactions. **Projects** discovers Codex worktrees automatically. Add a trusted project to the scan scope to see branches, locks and uncommitted changes. These items stay protected.

![Model details with three versions, shared bytes and two possible partial downloads](docs/img/en/models.png)

### Suggestions

Select **Suggestions** in Overview or AI storage. Recommendations are ranked by **verified reclaimable bytes**. Only rebuildable Cursor and Windsurf caches that pass the file checks and one of these thresholds appear.

- At least **100 MiB** with no changes for **24 hours**.
- At least **10 MB** with no changes for **7 days**.

![Two suggested caches showing estimated savings, days since modification and the impact of rebuilding](docs/img/en/suggestions.png)

Click a name to review its location. Close the tool, then choose **Review & clean** on one row. Only that cache goes to confirmation. Cancel to keep it. Modification time is a hint. DiskWarden still checks the files and running tool before removal. If no suggestions appear, you can still review **Tool caches** manually.

### Scope and safeguards

![Cursor and Windsurf caches selected for review. Conversations, snapshots and logs have a lock instead of a checkbox](docs/img/en/ai.png)

Open **AI storage → AI scan scope** to add model stores, opt projects into Git checks or exclude folders. Exclusions apply only to AI scans. Inventory runs locally and checks up to 60,000 entries per scan. Narrow the scope and rescan if results are incomplete.

| Tab | What you can inspect | What can change |
| --- | --- | --- |
| Tool caches | Choose **Details** for the path, detection reason and impact. Supported tools include Cursor, Windsurf, Codex, Claude Code, Gemini CLI and Antigravity. | Only recognized Chromium cache data and indexes from Cursor and Windsurf can be removed. Chats, snapshots, workspace data and logs stay locked. |
| Models | Inspect Ollama, LM Studio, Hugging Face, ComfyUI and Stable Diffusion stores. Look for large weights, Ollama tags and possible partial downloads. | Locate files here and manage models in the original tool. |
| Projects | Review test output, temporary scripts and Git worktrees in selected projects. | Locate or ignore a finding. Restore ignored entries under **AI scan scope**. Names and Git status cannot prove AI authorship. Modification dates do not show last use. |
| Duplicates | Compare same-size model files or test output on demand using full SHA-256 hashes. Hard links count once. | This tab is read-only. |

**Close the corresponding tool first.** In **Tool caches**, choose **Safe only**, select the caches and click **Review & clean**. Confirmation permanently removes verified cache files. The tool rebuilds them on launch. Each scan authorizes one batch for 30 minutes. Quick clean and weekly jobs exclude AI items. Standard cleanup skips a target if it would include a configured project or model folder.

## Standard cleanup and risk

### Development

- **Docker & WSL** keeps the existing default of pruning all unused build cache. Choose to retain 7 days, 30 days or 10 GB for both manual and weekly cleanup. The estimate is an upper bound before retention. The cleanup log uses the Docker result.
- **Project cleanup** opens a workspace on the Projects tab. Filter by type or last modification over 30, 90 or 180 days ago. Changing filters clears selections. Incomplete directories and nested Git repositories stay locked. Check that generated folders can be rebuilt before permanent deletion.
- **Software updates** queries the WinGet community source on demand. Only identifiable packages and versions appear. Confirm one package at a time. DiskWarden checks versions again before installation. Lists expire after ten minutes. Use Settings for DiskWarden itself.

![Development with WinGet updates](docs/img/en/developer.png)

![Project directory filters](docs/img/en/projects.png)

### Cleanup items

| Level | Before you confirm |
| --- | --- |
| Safe | Usually temporary or rebuildable data. Your next build or install may need to download packages again. Disk compaction still interrupts Docker and WSL. |
| Review | Check whether you need the writable layer of a stopped container, dependencies for offline builds or files in the Recycle Bin. |
| Danger | Orphan volumes may contain databases. Removing `Windows.old` affects rollback. Removing the hibernation file disables hibernation. Check your backups first. |

### Docker & WSL

![Docker images, build cache, stopped containers, orphan volumes and a virtual disk with a What's inside button](docs/img/en/docker.png)

**Build cache usage and reclaimable space are separate.** In the example, 12.6 GiB is occupied and Docker reports 8.20 GiB reclaimable. The latter is the internal upper bound. Missing or zero estimates are excluded. Growth and size alerts still track total usage. Docker values in decimal GB and binary GiB are converted separately.

Removing images can leave free space inside a WSL2 disk while Windows still sees a large VHDX file. Review Docker items first, then consider compaction to return unused space to Windows.

- Select unused images individually. Estimates use the layers unique to each image. Removal runs without forcing deletion of images a container has started using.
- On supported virtual disks, **What's inside** shows the largest folders under the mount point.
- Compaction temporarily shuts down Docker and WSL. The confirmation names containers without a restart policy. Save your work, then check that services came back afterward. [See the confirmation](docs/img/en/confirm.png)

### Windows and development

**Windows** covers user and system temporary files, Windows Update, Delivery Optimization, thumbnails, crash dumps, error reports, Prefetch, the Recycle Bin, Chrome and Edge caches, GPU shader caches, `Windows.old` and hibernation. [View Windows cleanup](docs/img/en/windows.png)

**Development** lists npm, Yarn, pnpm, pip, uv, NuGet, Gradle, Maven, Cargo, Go and VS Code caches. Keep package and module stores you need for offline builds.

## Disk usage

### Which folders grew?

- Choose one or more drives for sequential scanning. Pause, resume or stop, and expand completed folders while the scan runs. Navigate to any subfolder and choose **Rescan this folder** to measure just that path.
- Under **Changes**, name the end snapshot, select two scans and sort by growth or absolute change. Click a folder that still exists to locate it in the latest chart and list. Each volume and root path keeps up to 12 local snapshots of two directory levels. Incomplete results are marked, and the latest full baseline is retained.
- Switch between **File size** and **Size on disk** for the chart, folders and comparison. Hard links count once. The view flags detected sparse files, cloud placeholders and unavailable attributes.
- In Activity, check OneDrive and expand the first-level folders to see the combined size of local and pinned files. Check sync status in File Explorer before freeing local copies.

![Compare named snapshots before and after a build](docs/img/en/snapshots.png)

![Inspect completed folders while paused](docs/img/en/branches.png)

![OneDrive subfolders ranked by locally available files](docs/img/en/cloudfolders.png)

**Benchmark**　`npm run benchmark:analysis` creates 100 temporary directories, each with 1,000 two-byte files, then removes the fixture. On this Windows run the scanner reported the first completed folder in 45 ms and finished in 3.55 s. Peak sampled process RSS was 82 MiB and cancellation took about 1 ms. These are scanner timings. Results depend on hardware, directory layout and cloud availability.

Start with **Choose folder** or **Scan whole drive**. Click a segment or a row on the right to drill down. Use the breadcrumb to go back, open the current folder in Explorer or copy its path.

| Sunburst | Treemap |
| --- | --- |
| [![A sunburst shows several levels of folders](docs/img/en/analyze.png)](docs/img/en/analyze.png) | [![Rectangle area corresponds to the size of each folder](docs/img/en/treemap.png)](docs/img/en/treemap.png) |
| Follow nested folders from the center outward. | Compare sibling folders by area. |

One scan populates **Folders**, **Largest**, **Types**, **Projects**, **Changes** and **Duplicates**. Scan the same location again to see which folders grew or shrank across the first two levels.

- **Projects** identifies rebuildable directories such as `node_modules`, `.venv`, `.next` and `__pycache__`. Removal **permanently deletes** the selected directories. Confirm you can rebuild them first.
- **Duplicates** screens by size and file prefix, then hashes the full contents of remaining matches. The first copy in each group is kept. Selected copies go to the **Recycle Bin**. The separate AI duplicates tab is read-only. [View duplicate groups](docs/img/en/duplicates.png)

## Activity and tray

### Folder growth and capacity forecast

Use **Track folder** for up to 8 local folders. Each scan records logical sizes. **Measure again** refreshes on demand. Changes compare to a week ago or the earliest available reading. Paths and 30 days of readings stay in local `folders.json`. Stopping tracking removes that history. A scan cut short by permissions or the 120,000-entry limit keeps the previous baseline.

**Time to full** needs at least four days of readings on the same drive in the past 30 days. It uses the median of daily rates and only projects a date when usage is growing.

**Inspect OneDrive** reads metadata and reports logical sizes by file state. Actual local savings vary. Open the folder in Explorer, verify the files have synced and choose **Free up space** on the files you want.

![Weekly changes, projected time to full and OneDrive file states](docs/img/en/watch.png)

### Alerts and cleanup history

![Activity with 24-hour growth alerts, cleanup totals, net free space change, the last 30 days and a list of recent cleanups](docs/img/en/history.png)

**Storage growth** compares the first and most recent readings per source within the last 24 hours. The first scan establishes a baseline. You need two comparable readings. A bell appears on Overview when any source grows by **2 GiB** by default. Click it for a ranked list and select a source to inspect it. In this example, Ollama grew by 8.40 GiB. Check whether you need the newly downloaded models in Ollama.

- Coverage includes known AI tools and model stores, Docker build cache, Windows cleanup targets and developer caches. Growth includes protected data. Inspect the source for actual savings.
- Click **Alert threshold** to set a value from 0.1 to 1,000 GiB. With notifications enabled, a source can trigger one growth notification per 24 hours. Alerts from the same batch are grouped.
- **Monitor AI tools in the background** defaults to on. Readings are at least 30 minutes apart and respect exclusions. The background check skips projects, custom model folders and cleanup. Turn it off to use startup and manual scans only.
- Local `growth.json` stores standard source identifiers, sizes and timestamps. Changing AI folder exclusions resets the AI baseline.

In this example, cleanups processed **81 GiB** over 30 days and free space decreased by **59 GiB**. The first number adds up cleanup records. The second compares the first and last samples, so it also reflects new files. The log shows up to 12 recent cleanups.

- Left-click the tray icon for capacity, rescanning, standard cleanup and AI cache review. Closing the window leaves the app in the tray. Right-click and choose **Quit DiskWarden** to exit.
- Background scans run every 30 minutes by default. Adjust the interval and alert thresholds for free space and build cache in **Settings**.
- Weekly cleanup uses Windows Task Scheduler on Sundays at 03:00. It processes safe standard items that do not require elevation and writes to `auto-clean.log`.

## Appearance and controls

![Settings for language, theme, reduced motion, alerts, scheduling and updates](docs/img/en/settings.png)

Switch between English and Traditional Chinese, choose a light or dark theme, or follow Windows. Overview counters and trend lines animate, and detail panels slide in from the side. **Reduce motion** skips transitions and counters. DiskWarden also respects the system's motion preference.

## Build and test

Run `npm run benchmark:startup` and `npm run benchmark:apps` for startup and inventory measurements. `npm run shoot -- --beta` captures sample screens in both languages.

Install the [Tauri prerequisites for Windows](https://v2.tauri.app/start/prerequisites/). On this branch, `npm run dist` builds the beta installer and the separate preview ZIP. Use `npm run preview:build` and `npm run preview:verify` to build and exercise only the WebView2 preview. Run `npm run benchmark:roadmap` for the duplicate and directory density benchmarks.

`npm run benchmark:native` creates 4,096 temporary test files to compare background sampling, full measurement and both disk analyzers. The [4.0 evaluation (Traditional Chinese)](docs/roadmap/4.0-tauri.zh-TW.md) explains the results and migration criteria.

Use Windows x64, Node.js 22 and stable Rust for Windows x64. Install the MSVC build tools for the MSVC target. Run `npm run native` before `npm start` to use the native scanner. The installer includes the compiled helper. Quit any installed copy from the tray before running `npm start` for development. DiskWarden uses Electron 43. The main process handles disk operations through a limited set of calls exposed by an isolated preload script.

```powershell
npm ci
npm run dist
npm run verify:dist
npm run verify:all
```

The local build creates `dist/DiskWarden-Setup-4.0.0-beta.2.exe` without publishing. `verify:dist` loads the packaged renderer in an isolated profile. `verify:all` covers changes to cache files, diagnostic filtering, uninstall flows, AI protections, updates, disk compaction, layout, translations, analysis and desktop interaction. Run `npm run verify:updates` separately to test downloads and validation with the final installation and restart intercepted. Use `npm run shoot` to regenerate the screenshots with sample data. This uses any available local icons for a fixed set of example apps. The actual app list, paths and sizes are never included.

<details>
<summary>Targeted checks and implementation notes</summary>

| Run with `npm run` | Coverage |
| --- | --- |
| `icons`, `verify:icons` | Generate the ribbon W and its tray variants, then verify all ten embedded icon sizes in both Windows executables after packaging |
| `verify:apps` | Local app icons, batch ordering, cancellation, orphan discovery, file holders, quarantine and recovery conflicts |
| `verify:docker` | Cache bounds, zero and missing estimates, capacity units and growth tracking |
| `verify:ai`, `verify:updates` | Cache eligibility, protected paths, expired scans, release channels and corrupted downloads |
| `verify:compact`, `verify:compact-ui` | PowerShell quoting, elevated progress and status messages |
| `verify:catalogue`, `verify:i18n`, `verify:theme` | Translation keys, placeholders, live language switching and contrast |
| `verify:analyze`, `verify:sunburst`, `verify:asar` | Drill-down, chart geometry and archive size with Electron's filesystem behavior |
| `verify:overview`, `verify:desktop` | Storage sources, tray, keyboard and motion preferences, AI review and update prompts |

- Keep Docker output decoding separate from WSL output decoding. Docker uses UTF-8 and WSL uses UTF-16LE. BusyBox in Docker Desktop supports `df -P -k`.
- Wait for WSL shutdown before opening the VHDX. Use 64-bit arithmetic for byte counts in PowerShell.
- Update both `src/shared/i18n.js` and `src/shared/desktop-i18n.js` when adding a locale. Paths and scan results can appear in local test logs. Use only the fixture screenshots for publication.

</details>

[GitHub Actions release process](.github/RELEASING.md) · [Shrink-DockerVHD for PowerShell](https://github.com/h63016401/Shrink-DockerVHD) · [Icon license](assets/ui/LICENSE)

MIT © Chih-Hao (National Central University)
