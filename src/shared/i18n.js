'use strict';
// Translation catalogue, shared by the main process and the renderer.
//
// Design note: scanner.js returns message KEYS, never translated text. If it
// returned finished strings, switching language would require a full rescan
// (and a rescan of Docker takes seconds). Keys are resolved at render time.

const en = {
  'app.name': 'DiskWarden',

  // nav
  'nav.overview': 'Overview',
  'nav.docker': 'Docker',
  'nav.windows': 'Windows Junk',
  'nav.settings': 'Settings',

  // header
  'head.reclaimable': 'Reclaimable space',
  'head.hint.initial': 'Press Rescan to start',
  'head.summary': '{n} items · {safe} safe · scanned {time}',
  'btn.rescan': 'Rescan',
  'btn.rescanning': 'Scanning…',
  'btn.clean': 'Clean selected',
  'btn.cleanAmount': 'Clean selected {size}',

  // cards
  'card.vhdx': 'Docker virtual disk',
  'card.vhdx.sub': '{size} compactable',
  'card.docker': 'Docker reclaimable',
  'card.docker.running': '{n} containers running',
  'card.docker.off': 'Docker not running',
  'card.windows': 'Windows junk',
  'card.windows.sub': 'Temp · cache · dumps',
  'card.drive': '{letter} free space',
  'card.drive.sub': '{total} total · {pct}% free',
  'card.drive.trend': '{arrow} {size} / {days}d',

  // list
  'list.item': 'Item',
  'list.size': 'Size',
  'list.risk': 'Risk',
  'list.empty': 'Nothing to reclaim was found.',
  'group.docker': 'DOCKER',
  'group.vhdx': 'VIRTUAL DISK',
  'group.windows': 'WINDOWS',
  'risk.safe': 'Safe',
  'risk.review': 'Review',
  'risk.danger': 'Danger',
  'badge.admin': 'admin',
  'sel.count': '{sel} of {total} selected · {size}',
  'btn.selSafe': 'Select safe only',
  'btn.selNone': 'Clear selection',

  // settings
  'set.title': 'Settings',
  'set.sub': 'Changes apply immediately',
  'set.lang': 'Language',
  'set.lang.sub': 'Follows your system language by default',
  'set.lang.system': 'System default',
  'set.auto': 'Start with Windows',
  'set.auto.sub': 'Runs in the tray after you sign in',
  'set.min': 'Start minimised',
  'set.min.sub': 'Do not open the window on auto-start',
  'set.notif': 'Show notifications',
  'set.notif.sub': 'Warn once when space is low or the cache is large',
  'set.interval': 'Sampling interval',
  'set.interval.sub': 'Minutes. Reads capacity only; never wakes Docker',
  'set.cache': 'Build cache threshold',
  'set.cache.sub': 'GB. Notify when the build cache exceeds this',
  'set.free': 'Low space threshold',
  'set.free.sub': 'Percent. Warn when free space drops below this',
  'btn.openData': 'Open data and log folder',

  // dialogs
  'dlg.confirmTitle': 'About to clean {size}',
  'dlg.willProcess': 'Will process <b>{n}</b> items:',
  'dlg.adminNote': 'Some items need administrator rights; a UAC prompt will appear.',
  'dlg.irreversible': 'Irreversible items',
  'dlg.compactWarn': 'Compacting the virtual disk briefly stops Docker and WSL',
  'dlg.compactBody': 'No containers or data are deleted, and Docker restarts automatically afterwards.',
  'dlg.noRestart': '<b>Note:</b> these containers have no restart policy and will not come back on their own:',
  'dlg.allRestart': 'Every running container has a restart policy and will come back automatically.',
  'btn.cancel': 'Cancel',
  'btn.startClean': 'Start cleaning',
  'btn.confirmClean': 'Clean',
  'dlg.cleaning': 'Cleaning…',
  'dlg.doneFreed': 'Done — freed {size}',
  'dlg.incomplete': 'Cleaning did not finish',
  'btn.done': 'Done',

  // progress log
  'log.freed': '{name} — freed {size}',
  'log.failed': '{name} — {note}',
  'log.compactStart': 'Starting virtual disk compaction. Approve the UAC prompt…',
  'log.compactOk': '{path} — freed {size} ({engine})',
  'log.compactFail': 'Compaction failed: {error}',
  'log.error': 'Error: {msg}',
  'err.scanFailed': 'Scan failed: {msg}',

  // tray
  'tray.free': '{letter} {size} free ({pct}%)',
  'tray.reclaimable': 'Reclaimable {size}',
  'tray.notScanned': 'Not scanned yet',
  'tray.open': 'Open window',
  'tray.rescan': 'Rescan now',
  'tray.quickClean': 'Quick clean (safe items)',
  'tray.autoStart': 'Start with Windows',
  'tray.quit': 'Quit DiskWarden',

  // notifications
  'notif.lowTitle': 'Disk space is low',
  'notif.lowBody': '{letter} has {free} left ({pct}%). {reclaim} can be reclaimed.',
  'notif.cacheTitle': 'Docker build cache is large',
  'notif.cacheBody': 'The build cache has reached {size} and can be safely cleared.',

  // scan item names
  'item.docker.buildcache': 'Docker build cache',
  'item.docker.buildcache.d': '{n} records · rebuilt automatically on the next build',
  'item.docker.images.unused': 'Unused images',
  'item.docker.images.unused.d': '{active} of {total} images in use',
  'item.docker.volumes.orphan': 'Orphan volumes',
  'item.docker.volumes.orphan.d': 'May hold database content; deletion cannot be undone',
  'item.docker.containers.stopped': 'Stopped containers',
  'item.docker.containers.stopped.d': 'Removes container layers only; images and volumes are kept',
  'item.vhdx.dockerData': 'Docker Desktop data disk',
  'item.vhdx.dockerSystem': 'Docker Desktop system disk',
  'item.vhdx.wsl': 'WSL: {name}',
  'item.vhdx.d': 'File {file} · actually using {used}',
  'item.vhdx.dUnknown': 'Requires Docker/WSL to be stopped before compacting',
  'item.win.temp.user': 'User temporary files',
  'item.win.temp.user.d': 'Application scratch files, mostly unneeded after a reboot',
  'item.win.temp.system': 'Windows system temporary files',
  'item.win.temp.system.d': 'System-level temp directory',
  'item.win.update': 'Windows Update cache',
  'item.win.update.d': 'Downloads for updates already installed',
  'item.win.delivery': 'Delivery Optimization cache',
  'item.win.delivery.d': 'Peer-to-peer update sharing cache',
  'item.win.thumbs': 'Thumbnail cache',
  'item.win.thumbs.d': 'Explorer thumbnails, rebuilt on next browse',
  'item.win.crashdump': 'Crash dumps',
  'item.win.crashdump.d': 'Memory dumps written when a program crashes',
  'item.win.werreports': 'Windows Error Reporting',
  'item.win.werreports.d': 'Queued and archived error reports',
  'item.win.prefetch': 'Prefetch cache',
  'item.win.prefetch.d': 'Boot acceleration data; first few launches will be slower',
  'item.win.recyclebin': 'Recycle Bin',
  'item.win.recyclebin.d': 'Files cannot be restored once emptied',
  'item.win.recyclebin.dn': '{n} items · files cannot be restored once emptied',
  'item.browser.chrome': 'Chrome cache',
  'item.browser.edge': 'Edge cache',
  'item.browser.d': 'Bookmarks, passwords and sessions are unaffected',
  'item.win.windowsold': 'Previous Windows installation (Windows.old)',
  'item.win.windowsold.d': 'Removes the ability to roll back to the previous Windows build',
  'item.win.hiberfil': 'Hibernation file (hiberfil.sys)',
  'item.win.hiberfil.d': 'Disables hibernation and fast startup',
  'item.win.hiberfil.dPct': 'Disables hibernation and fast startup (about {pct}% of RAM; exact size needs elevation)',
  'detail.partial': '{base} (large directory, value is an estimate)',

  // cleaner notes
  'clean.removed': 'Removed {n} items',
  'clean.removedSkipped': 'Removed {n} items, {skipped} in use and skipped',
  'clean.recycleDone': 'Recycle Bin emptied',
  'clean.needAdminWinold': 'Needs elevation — use the elevated cleanup',
  'clean.needAdminHiber': 'Needs elevation to disable hibernation (powercfg /h off)',
  'clean.needAdminVhdx': 'Needs elevation — use Compact virtual disk',
  'clean.uacPrompt': 'Administrator rights required. Approve the UAC prompt…',
  'clean.uacCancelled': 'UAC was cancelled, or the elevated run failed',
  'clean.hiberOk': 'Hibernation disabled and hiberfil.sys removed',
  'clean.hiberFail': 'Could not disable hibernation',
  'clean.winoldOk': 'Windows.old removed',
  'clean.winoldPartial': 'Some files could not be removed',
  'clean.cleaned': 'Cleaned',
  'clean.unknown': 'Unknown item: {id}',
  'compact.noTargets': 'No virtual disk available to compact',
  'compact.stopping': 'Stopping Docker and WSL… (UAC approval required)',
  'compact.done': 'Compaction finished, freed {size}. Waiting for Docker to restart…',
  'progress.processing': 'Processing: {name}',
};

const zhTW = {
  'app.name': 'DiskWarden',

  'nav.overview': '總覽',
  'nav.docker': 'Docker',
  'nav.windows': 'Windows 垃圾',
  'nav.settings': '設定',

  'head.reclaimable': '可回收空間',
  'head.hint.initial': '按下「重新掃描」開始',
  'head.summary': '{n} 個項目・安全項目共 {safe}・{time} 掃描',
  'btn.rescan': '重新掃描',
  'btn.rescanning': '掃描中…',
  'btn.clean': '清理選取項目',
  'btn.cleanAmount': '清理選取的 {size}',

  'card.vhdx': 'Docker 虛擬磁碟',
  'card.vhdx.sub': '可壓縮 {size}',
  'card.docker': 'Docker 可回收',
  'card.docker.running': '{n} 個容器執行中',
  'card.docker.off': 'Docker 未執行',
  'card.windows': 'Windows 垃圾',
  'card.windows.sub': '暫存・快取・傾印',
  'card.drive': '{letter} 可用空間',
  'card.drive.sub': '共 {total}・剩 {pct}%',
  'card.drive.trend': '{arrow} {size} / {days} 天',

  'list.item': '項目',
  'list.size': '大小',
  'list.risk': '風險',
  'list.empty': '沒有找到可回收的項目。',
  'group.docker': 'DOCKER',
  'group.vhdx': '虛擬磁碟',
  'group.windows': 'WINDOWS',
  'risk.safe': '安全',
  'risk.review': '檢閱',
  'risk.danger': '危險',
  'badge.admin': '需提權',
  'sel.count': '已選 {sel} / {total} 項 · {size}',
  'btn.selSafe': '只選安全項目',
  'btn.selNone': '取消全選',

  'set.title': '設定',
  'set.sub': '變更會立即套用',
  'set.lang': '顯示語言',
  'set.lang.sub': '預設跟隨系統語言',
  'set.lang.system': '跟隨系統',
  'set.auto': '開機時自動啟動',
  'set.auto.sub': '登入 Windows 後常駐於系統匣',
  'set.min': '啟動時最小化',
  'set.min.sub': '自動啟動時不彈出主視窗',
  'set.notif': '顯示通知',
  'set.notif.sub': '空間偏低或快取過大時提醒一次',
  'set.interval': '背景取樣間隔',
  'set.interval.sub': '分鐘。只讀取容量，不會喚醒 Docker',
  'set.cache': '建置快取警示門檻',
  'set.cache.sub': 'GB。超過就提醒可以清理',
  'set.free': '可用空間警示門檻',
  'set.free.sub': '%。低於此比例時警告',
  'btn.openData': '開啟資料與紀錄資料夾',

  'dlg.confirmTitle': '即將清理 {size}',
  'dlg.willProcess': '將處理 <b>{n}</b> 個項目：',
  'dlg.adminNote': '部分項目需要系統管理員權限，過程中會跳出 UAC 視窗。',
  'dlg.irreversible': '無法復原的項目',
  'dlg.compactWarn': '壓縮虛擬磁碟需要短暫關閉 Docker 與 WSL',
  'dlg.compactBody': '容器與資料不會被刪除，完成後會自動重新啟動 Docker。',
  'dlg.noRestart': '<b>注意：</b>以下容器沒有 restart policy，重啟後不會自動回來：',
  'dlg.allRestart': '所有執行中的容器都有 restart policy，會自動回來。',
  'btn.cancel': '取消',
  'btn.startClean': '開始清理',
  'btn.confirmClean': '確定清理',
  'dlg.cleaning': '清理中…',
  'dlg.doneFreed': '完成 — 共釋出 {size}',
  'dlg.incomplete': '清理未完成',
  'btn.done': '完成',

  'log.freed': '{name} — 釋出 {size}',
  'log.failed': '{name} — {note}',
  'log.compactStart': '開始壓縮虛擬磁碟，請在 UAC 視窗按「是」…',
  'log.compactOk': '{path} — 釋出 {size}（{engine}）',
  'log.compactFail': '壓縮失敗：{error}',
  'log.error': '發生錯誤：{msg}',
  'err.scanFailed': '掃描失敗：{msg}',

  'tray.free': '{letter} 可用 {size}（{pct}%）',
  'tray.reclaimable': '可回收 {size}',
  'tray.notScanned': '尚未掃描',
  'tray.open': '開啟主視窗',
  'tray.rescan': '立即重新掃描',
  'tray.quickClean': '快速清理（安全項目）',
  'tray.autoStart': '開機時自動啟動',
  'tray.quit': '結束 DiskWarden',

  'notif.lowTitle': '磁碟空間偏低',
  'notif.lowBody': '{letter} 只剩 {free}（{pct}%），可回收 {reclaim}。',
  'notif.cacheTitle': 'Docker 建置快取偏大',
  'notif.cacheBody': '建置快取已達 {size}，可安全清除。',

  'item.docker.buildcache': 'Docker 建置快取',
  'item.docker.buildcache.d': '{n} 筆 · 下次建置會自動重建',
  'item.docker.images.unused': '未使用的映像',
  'item.docker.images.unused.d': '{total} 個映像中，{active} 個使用中',
  'item.docker.volumes.orphan': '孤兒 Volume',
  'item.docker.volumes.orphan.d': '可能含資料庫內容，刪除後無法復原',
  'item.docker.containers.stopped': '已停止的容器',
  'item.docker.containers.stopped.d': '僅移除容器層，映像與 Volume 保留',
  'item.vhdx.dockerData': 'Docker Desktop 資料磁碟',
  'item.vhdx.dockerSystem': 'Docker Desktop 系統磁碟',
  'item.vhdx.wsl': 'WSL: {name}',
  'item.vhdx.d': '檔案 {file} · 實際使用 {used}',
  'item.vhdx.dUnknown': '需關閉 Docker/WSL 後壓縮',
  'item.win.temp.user': '使用者暫存檔',
  'item.win.temp.user.d': '應用程式暫存，重開機後多半不再需要',
  'item.win.temp.system': 'Windows 系統暫存檔',
  'item.win.temp.system.d': '系統層級暫存目錄',
  'item.win.update': 'Windows Update 快取',
  'item.win.update.d': '已安裝更新的下載檔，可安全刪除',
  'item.win.delivery': '傳遞最佳化快取',
  'item.win.delivery.d': '更新 P2P 分享快取',
  'item.win.thumbs': '縮圖快取',
  'item.win.thumbs.d': '檔案總管縮圖，下次瀏覽會自動重建',
  'item.win.crashdump': '錯誤傾印與當機報告',
  'item.win.crashdump.d': '程式當機時產生的記憶體傾印',
  'item.win.werreports': 'Windows 錯誤回報',
  'item.win.werreports.d': '待送出與已封存的錯誤報告',
  'item.win.prefetch': 'Prefetch 快取',
  'item.win.prefetch.d': '開機加速資料，刪除後前幾次啟動會略慢',
  'item.win.recyclebin': '資源回收筒',
  'item.win.recyclebin.d': '清空後檔案無法再還原',
  'item.win.recyclebin.dn': '{n} 個項目 · 清空後檔案無法再還原',
  'item.browser.chrome': 'Chrome 快取',
  'item.browser.edge': 'Edge 快取',
  'item.browser.d': '不影響書籤、密碼與登入狀態',
  'item.win.windowsold': '舊版 Windows 安裝檔 (Windows.old)',
  'item.win.windowsold.d': '刪除後無法退回前一個 Windows 版本',
  'item.win.hiberfil': '休眠檔 hiberfil.sys',
  'item.win.hiberfil.d': '停用休眠才能移除，會失去快速啟動',
  'item.win.hiberfil.dPct': '停用休眠才能移除，會失去快速啟動（約為實體記憶體的 {pct}%，需提權才能精確量測）',
  'detail.partial': '{base}（大型目錄，數值為估算）',

  'clean.removed': '移除 {n} 項',
  'clean.removedSkipped': '移除 {n} 項，{skipped} 項使用中已略過',
  'clean.recycleDone': '已清空資源回收筒',
  'clean.needAdminWinold': '需要提權，請使用「以系統管理員身分清理」',
  'clean.needAdminHiber': '需要提權停用休眠 (powercfg /h off)',
  'clean.needAdminVhdx': '需要提權壓縮，請使用「壓縮虛擬磁碟」',
  'clean.uacPrompt': '需要系統管理員權限，請在 UAC 視窗按「是」…',
  'clean.uacCancelled': 'UAC 被取消或提權執行失敗',
  'clean.hiberOk': '已停用休眠並移除 hiberfil.sys',
  'clean.hiberFail': '停用休眠失敗',
  'clean.winoldOk': '已移除 Windows.old',
  'clean.winoldPartial': '部分檔案無法移除',
  'clean.cleaned': '已清理',
  'clean.unknown': '未知的項目：{id}',
  'compact.noTargets': '沒有可壓縮的虛擬磁碟',
  'compact.stopping': '正在關閉 Docker 與 WSL…（需要 UAC 授權）',
  'compact.done': '壓縮完成，釋出 {size}。等待 Docker 重新啟動…',
  'progress.processing': '處理中：{name}',
};

const CATALOGUES = { en, 'zh-TW': zhTW };
const LANGUAGES = [
  { code: 'en', label: 'English' },
  { code: 'zh-TW', label: '繁體中文' },
];

/** Map an OS locale onto a catalogue we ship. */
function resolveSystemLocale(raw) {
  const l = String(raw || '').toLowerCase();
  // zh-TW, zh-Hant, zh-HK and zh-MO all read Traditional Chinese.
  if (/^zh\b/.test(l) && /(tw|hant|hk|mo)/.test(l)) return 'zh-TW';
  if (/^zh\b/.test(l)) return 'zh-TW'; // no Simplified catalogue yet
  return 'en';
}

/** Look up a key and substitute {placeholders}. Unknown keys fall back to
 *  English, then to the key itself, so a missing translation degrades to
 *  readable text rather than an empty label. */
function translate(lang, key, vars) {
  const table = CATALOGUES[lang] || CATALOGUES.en;
  let s = table[key];
  if (s === undefined) s = CATALOGUES.en[key];
  if (s === undefined) return key;
  if (vars) {
    for (const [k, v] of Object.entries(vars)) {
      s = s.split(`{${k}}`).join(String(v));
    }
  }
  return s;
}

module.exports = { CATALOGUES, LANGUAGES, resolveSystemLocale, translate };
