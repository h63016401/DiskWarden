# DiskWarden

**English** · [繁體中文](README.zh-TW.md)

Reclaim disk space from Docker Desktop / WSL2 virtual disks and Windows junk — with a tray monitor that tells you before things get tight.

> A WSL2 VHDX only ever grows. Delete 100 GB of images inside Docker and Windows still shows the same disk usage, because that space became a hole *inside* the file. DiskWarden joins the two halves of the job: clean up Docker, then hand the hole back to Windows.

![Overview](docs/img/en/overview.png)

---

## Why this exists

| Problem | What DiskWarden does |
|---|---|
| `docker system df` says 180 GB reclaimable, but deleting it might break something | Every finding is tagged **safe / review / danger** with the consequence spelled out |
| You clean Docker and free space doesn't move | Detects the gap between VHDX file size and real usage, compacts it in one click |
| Afraid a cleanup will kill running containers | Checks each container's restart policy first and **names the ones that won't come back** |
| Windows junk is scattered across a dozen folders | Scans 13 categories, including the hibernation file and `Windows.old` |
| No idea when the disk will fill up again | Lives in the tray, tracks the trend, warns once when space or cache crosses a threshold |

---

## Install

Download `DiskWarden-Setup-1.2.3.exe` from [Releases](../../releases) and run it.

The installer needs no admin rights — it installs per-user. Only specific actions (compacting a VHDX, clearing the Windows Update cache) prompt for elevation.

> **SmartScreen warning:** the installer is unsigned, so Windows shows "Windows protected your PC" on first run. Click **More info → Run anyway**. A code-signing certificate costs a few hundred USD a year, which is hard to justify for a free tool.

### Build from source

```bash
npm install
npm run dist        # produces dist/DiskWarden-Setup-1.2.3.exe
npm start           # run without packaging
```

### Verification

```bash
npm run verify:all      # everything below, in order
```

| Command | Checks |
|---|---|
| `npm run verify` | packaged build matches the installed copy, ignoring PNG encoder noise |
| `npm run verify:sunburst` | arc geometry, including the full-turn case that cannot be drawn as an arc |
| `npm run verify:asar` | `.asar` archives are sized correctly — **must run under Electron**, since plain Node has no asar shim and the bug cannot occur |
| `npm run verify:theme` | measured contrast in both themes, and that no rule pins a literal colour |
| `npm run verify:compact` | escaping in the generated PowerShell, and the elevated progress pipeline |
| `npm run verify:i18n` | both languages render, no raw keys, nothing stranded in the previous language |
| `npm run verify:analyze` | the analyze view paints its own chart and lists from a real scan |
| `npm run install:verify` | installs the built package and confirms the running process is the installed copy |

The CDP-based checks (`verify:i18n`, `verify:analyze`, and both `shoot` scripts) start and stop their own app instance through `scripts/with-app.cjs`. It spawns Electron detached and polls until CDP answers, rather than launching it in the foreground and sleeping — a GUI process started in the foreground never returns, so that pattern leaves the shell hanging until something else kills it.

---

## Safety model

This is a deletion tool, so the boundaries are explicit.

### What never happens

- **Running containers are never stopped.** The only action that touches Docker's lifecycle is VHDX compaction, which says so up front and asks first.
- **Mounted volumes are never removed.** Only the "orphan volumes" entry touches volumes at all; it is tagged **danger** and unchecked by default.
- **There is no generic delete API.** Each action maps to a hard-coded id and path, so the renderer cannot ask the main process to delete an arbitrary location.
- **Compaction moves no data.** It returns the empty space inside the file to Windows; containers and images are untouched.

### Three risk tiers

| Tier | Meaning | Examples |
|---|---|---|
| 🟢 **Safe** | Regenerates automatically, or was disposable to begin with | Build cache, Temp, thumbnail cache, browser cache |
| 🟡 **Review** | Needs re-downloading or rebuilding, but no data is lost | Unused images, stopped containers, Prefetch |
| 🔴 **Danger** | **Data is gone permanently** | Orphan volumes (may hold databases), `Windows.old`, hibernation file |

**Nothing is selected by default.** Pick what you want, or hit *Select safe items only*.

![Confirmation dialog](docs/img/en/confirm.png)

The confirmation dialog lists exactly what will be processed, warns about anything irreversible, and for compaction reports whether every running container will return on its own.

---

## What it scans

### Docker

![Docker view](docs/img/en/docker.png)

Build cache, unused images, stopped containers, orphan volumes — read from `docker system df` for exact byte counts, not estimates. Virtual disks cover `docker_data.vhdx` plus the `ext4.vhdx` of every registered WSL distro, each showing file size against actual usage so you can see the reclaimable hole.

### Windows

![Windows junk view](docs/img/en/windows.png)

User and system Temp, Windows Update cache, Delivery Optimization, thumbnail cache, crash dumps, error reports, Prefetch, Recycle Bin, Chrome and Edge caches, `Windows.old`, and `hiberfil.sys`.

---

## Tray monitor

- Samples every 30 minutes (configurable). Reads capacity only — **it never wakes Docker up**.
- The tray icon is tinted by free space: indigo normally, amber below 15%, red below 7%.
- Notifies once when space runs low or the build cache passes your threshold, and does not nag about the same condition again.
- Right-click to rescan, run a quick safe-only clean, or open the main window.
- Closing the window hides it to the tray; **Quit** in the tray menu exits for real.

![Settings](docs/img/en/settings.png)

**Weekly automatic clean** registers a Windows scheduled task (Sundays 03:00) that runs the app headless with `--auto-clean`, clears the safe items, logs to `auto-clean.log`, and exits. It is a Task Scheduler entry rather than an in-app timer because a weekly clean that only fires while the window happens to be open is not a schedule.

### Motion

Durations follow a budget rather than taste — small UI 150–200ms, panels 200–300ms, view transitions 320ms, exits at ~75% of their entrance. Everything animates `transform`/`opacity` only; the sunburst repaints 100+ arcs at once and anything touching layout visibly stutters.

`prefers-reduced-motion` collapses all of it. Not "less motion" — none, because a large rotating chart is exactly what that setting exists to stop. The spinner and indeterminate bar are the only survivors, since they communicate "work is happening" and have no static equivalent.

---

## Disk usage analysis

![Disk usage](docs/img/en/analyze.png)

A sunburst of where the space actually went. Pick a folder for a result in seconds, or scan the whole drive — the walk runs at roughly 30,000 files/second, so a full C: takes a minute or two and can be stopped at any point.

Click a ring segment or a row to drill in; the breadcrumb walks back out. The centre always reads the segment under the pointer, so you can sweep the chart and watch the numbers rather than hunting for a tooltip.

One walk produces all three tabs. Folders, largest files, and duplicate candidates come from the same traversal, because scanning the same tree three times to answer three questions about it costs three times as much for no new information.

### Duplicates

![Duplicates](docs/img/en/duplicates.png)

Files with a unique size cannot be duplicates, so only size collisions are ever read. Those get a 64 KB head hash first, and only survivors are read end-to-end — two 4 GB files that differ in their first block are separated after 128 KB instead of 8 GB.

**The first copy in each group is never selectable.** A duplicate group with every row ticked is how someone deletes the only copy they had.

Deletions from this view go to the **Recycle Bin**, not a hard unlink — these are your own documents, not caches known to be disposable.

---

## Language

DiskWarden ships in **English** and **繁體中文**, and follows your Windows display language on first run. Change it under *Settings → Display language*; the switch is immediate and does not require a restart or a rescan.

That last part is a design constraint rather than a detail: the scanner returns message *keys* across the IPC boundary, never finished sentences. Had it returned translated text, switching language would have meant re-running a scan — several seconds of Docker and filesystem work — just to relabel a list that had not changed.

Adding a language means adding one catalogue to `src/shared/i18n.js`; nothing else needs touching, and `npm run verify:i18n` drives the running app to check that both languages render with no raw keys and no strings stranded in the previous language.

---

## Technical notes

Electron 43 plus native Windows APIs. No frontend framework, and the renderer has no Node access (`contextIsolation` on, communicating over a small named IPC surface).

`npm audit` is clean. Dependencies are kept on supported releases — each Electron major is maintained for roughly six months, and an EOL runtime is not something to leave resident in a user's tray.

Things that cost time to work out, recorded so they don't have to be rediscovered:

- **`docker-desktop` ships BusyBox**, whose `df` rejects `--output=used`. Probe with POSIX `df -P -k` instead.
- **`docker.exe` emits UTF-8 while `wsl.exe` emits UTF-16LE.** Setting one console encoding globally corrupts the other — this once reported 22 running containers as 1.
- **`hiberfil.sys` is invisible to the .NET file APIs** without elevation, so its size is derived from the power configuration in the registry.
- **PowerShell's `[Math]::Max(0, $x)` infers Int32** from the literal and overflows on any byte count above 2 GB.
- **Confirm `wsl --shutdown` actually finished** before compacting; a live VM holds the VHDX open and compaction silently does nothing.
- **CSP `style-src` needs `'self'`**, or the external stylesheet is blocked and the whole UI renders unstyled.
- **`[hidden]` loses to `display: grid`** in CSS specificity, which showed every modal at startup until `.overlay[hidden]{display:none}` was added.
- **A dev run exiting instantly is usually not a bug** — the installed copy holds the single-instance lock. Quit it first.

---

## Related

[Shrink-DockerVHD](https://github.com/h63016401/Shrink-DockerVHD) — the same VHDX compaction as a PowerShell script, for scheduled or headless use.

---

## License

MIT © Chih-Hao (National Central University)
