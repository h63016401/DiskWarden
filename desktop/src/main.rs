#![cfg_attr(not(debug_assertions), windows_subsystem = "windows")]
use diskwarden_native::{
    analysis::{self, Control, Node, Report},
    scan,
};
use serde_json::{json, Value};
use std::{
    collections::{HashMap, HashSet},
    os::windows::{fs::MetadataExt, process::CommandExt},
    path::{Path, PathBuf},
    sync::{Arc, Mutex},
    time::Instant,
};
use tauri::{
    ipc::Channel,
    menu::{Menu, MenuItem},
    tray::{MouseButton, MouseButtonState, TrayIconBuilder, TrayIconEvent},
    AppHandle, Manager, State, WebviewWindow,
};
use windows_sys::Win32::Storage::FileSystem::GetDriveTypeW;

#[derive(Default)]
struct Session {
    roots: HashSet<String>,
    opened: Option<String>,
    report: Option<Arc<Report>>,
    job: Option<Arc<Control>>,
    revision: u64,
    ui: Option<String>,
    boot: Option<BootScan>,
}
struct BootScan {
    root: String,
    job: Arc<Control>,
    task: std::thread::JoinHandle<Answer<(Report, u64)>>,
    events: Arc<Mutex<Option<Channel<Value>>>>,
}
impl BootScan {
    fn launch(root: String) -> Option<Self> {
        let job = Arc::new(Control::default());
        let events = Arc::new(Mutex::new(None::<Channel<Value>>));
        let worker = job.clone();
        let stream = events.clone();
        let input = root.clone();
        let task = std::thread::Builder::new()
            .name("initial-analysis".into())
            .stack_size(16 * 1024 * 1024)
            .spawn(move || run_scan(input, worker, &stream))
            .ok()?;
        Some(Self {
            root,
            job,
            task,
            events,
        })
    }
}
type Shared = Arc<Mutex<Session>>;
type Answer<T> = Result<T, String>;
fn authorize(path: &str) -> bool {
    let Some(p) = scan::local(path) else {
        return false;
    };
    if path.contains('\0') || path.contains(['*', '?']) {
        return false;
    }
    p.ancestors().all(|a| {
        std::fs::symlink_metadata(a)
            .is_ok_and(|m| m.file_attributes() & (scan::REPARSE | scan::REMOTE) == 0)
    })
}
fn node<'a>(root: &'a Node, path: &str) -> Option<&'a Node> {
    if root.path == path {
        return Some(root);
    }
    let target = Path::new(path);
    let child = root.children.iter().find(|n| target.starts_with(&n.path))?;
    node(child, path)
}
fn view(n: &Node, depth: usize) -> Value {
    let children: Vec<_> = if depth == 0 {
        vec![]
    } else {
        n.children
            .iter()
            .map(|child| view(child, depth - 1))
            .collect()
    };
    json!({"path":n.path,"name":n.name,"size":n.size,"allocated":n.allocated,"partial":n.partial,"files":n.files,
      "cloud":n.cloud,"sparse":n.sparse,"links":n.links,"unreadable":n.unreadable,"children":children,"more":depth==0&&!n.children.is_empty()})
}
fn volume(root: &str) -> Option<u32> {
    let drive = Path::new(root).ancestors().last()?.as_os_str().to_str()?;
    let wide = drive.encode_utf16().chain([0]).collect::<Vec<_>>();
    let mut serial = 0;
    let ok = unsafe {
        windows_sys::Win32::Storage::FileSystem::GetVolumeInformationW(
            wide.as_ptr(),
            std::ptr::null_mut(),
            0,
            &mut serial,
            std::ptr::null_mut(),
            std::ptr::null_mut(),
            std::ptr::null_mut(),
            0,
        )
    };
    (ok != 0).then_some(serial)
}
fn snapshot(data: &Report, ms: u64, revision: u64) -> Value {
    let projects:Vec<_>=data.projects.iter().map(|p|json!({"path":p.path,"project":p.project,"kind":p.kind,"size":p.size,"files":p.files,"mtime":p.mtime,"protected":true})).collect();
    json!({"ok":true,"volume":volume(&data.root.path),"root":view(&data.root,4),"projects":projects,"largest":data.largest,
      "types":data.types.iter().take(500).collect::<Vec<_>>(),"dupCandidates":data.size_groups.len(),
      "stats":{"engine":"rust","bytes":data.root.size,"files":data.root.files,"dirs":data.dirs,"ms":ms},"revision":revision})
}
#[tauri::command]
fn ready(window: WebviewWindow) -> Answer<()> {
    if window.label() != "main" {
        return Err("window".into());
    }
    if !std::env::args().any(|a| a == "--verify-hidden") {
        window.show().map_err(|e| e.to_string())?;
    }
    Ok(())
}
#[tauri::command]
fn initial(state: State<Shared>) -> Value {
    take_initial(&mut state.lock().unwrap())
}
fn take_initial(s: &mut Session) -> Value {
    let mut elapsed = 0;
    if s.boot.as_ref().is_some_and(|b| b.task.is_finished()) {
        let boot = s.boot.take().unwrap();
        match boot.task.join() {
            Ok(Ok((data, ms))) => {
                s.opened = None;
                s.revision += 1;
                s.report = Some(Arc::new(data));
                elapsed = ms;
            }
            _ => {
                s.opened = None;
                return json!({"failed":true});
            }
        }
    }
    json!({"ui":s.ui.take(),"path":s.opened.take(),"last":s.report.as_ref().map(|r|snapshot(r,elapsed,s.revision))})
}
#[tauri::command]
async fn choose(state: State<'_, Shared>) -> Answer<Option<String>> {
    let value = rfd::AsyncFileDialog::new().pick_folder().await;
    let Some(choice) = value else { return Ok(None) };
    let dir = choice.path().to_str().ok_or("path")?.to_owned();
    if !authorize(&dir) {
        return Err("protected".into());
    }
    state.lock().unwrap().roots.insert(dir.clone());
    Ok(Some(dir))
}
// Only project the fields the read-only list needs. The WebView never
// receives registry keys, uninstall commands, executable paths or icons.
fn installed_programs() -> Answer<Value> {
    use diskwarden_native::{apps, inventory};
    let live = apps::processes().unwrap_or_else(|| json!([]));
    let images: Vec<String> = live
        .as_array()
        .into_iter()
        .flatten()
        .filter_map(|v| v.as_str())
        .map(str::to_lowercase)
        .collect();
    let mut rows = Vec::new();
    for p in inventory::programs()? {
        let name = p.name.trim();
        if p.hidden || name.is_empty() || p.command.is_empty() {
            continue;
        }
        let lower = name.to_lowercase();
        if [
            "diskwarden",
            "hotfix",
            "redistributable",
            "webview2 runtime",
            "windows sdk",
            "windows driver",
            "windows update",
            ".net core",
            ".net runtime",
            "security update",
        ]
        .iter()
        .any(|term| lower.contains(term))
        {
            continue;
        }
        let dir = p.location.trim_matches('"').trim_end_matches('\\');
        let running = scan::local(dir).is_some()
            && dir.len() > 3
            && images
                .iter()
                .any(|image| image.starts_with(&(dir.to_lowercase() + "\\")));
        rows.push(json!({"name":name,"version":p.version,"publisher":p.publisher,"size":p.size,"scope":p.scope,"running":running}));
    }
    rows.sort_by_key(|r| std::cmp::Reverse(r["size"].as_u64()));
    Ok(Value::Array(rows))
}
#[tauri::command]
async fn inventory(kind: String) -> Answer<Value> {
    static BUSY: std::sync::atomic::AtomicBool = std::sync::atomic::AtomicBool::new(false);
    use std::sync::atomic::Ordering;
    if BUSY.swap(true, Ordering::Acquire) {
        return Err("busy".into());
    }
    let result = tauri::async_runtime::spawn_blocking(move || match kind.as_str() {
        "apps" => installed_programs(),
        "cache" => {
            let base = std::env::var_os("LOCALAPPDATA").ok_or("local")?;
            diskwarden_native::cache_catalog::usage(Path::new(&base))
                .ok_or_else(|| "measurement".into())
        }
        _ => Err("scope".into()),
    })
    .await;
    BUSY.store(false, Ordering::Release);
    result.map_err(|_| "worker")?
}
#[tauri::command]
fn drives(state: State<Shared>) -> Vec<String> {
    let mut result = vec![];
    for letter in 'C'..='Z' {
        let root = format!("{letter}:\\");
        let wide: Vec<_> = root.encode_utf16().chain([0]).collect();
        if unsafe { GetDriveTypeW(wide.as_ptr()) } == 3 {
            state.lock().unwrap().roots.insert(root.clone());
            result.push(root);
        }
    }
    result
}
#[tauri::command]
fn control(state: State<Shared>, action: String) -> bool {
    if let Some(job) = state.lock().unwrap().job.as_ref() {
        match action.as_str() {
            "pause" => {
                job.pause(true);
                return true;
            }
            "resume" => job.pause(false),
            "cancel" => job.cancel(),
            _ => {}
        }
    }
    false
}
// A folder supplied at launch is an explicit read request. Start it in
// parallel with WebView creation, and hand off the same job if still busy.
fn run_scan(
    root: String,
    worker: Arc<Control>,
    events: &Mutex<Option<Channel<Value>>>,
) -> Answer<(Report, u64)> {
    let started = Instant::now();
    if !authorize(&root) {
        return Err("protected".into());
    }
    let p = Path::new(&root);
    let serial = volume(&root).ok_or("volume")?;
    let before = std::fs::canonicalize(p).map_err(|_| "unavailable")?;
    let data = analysis::analyze(&root, 200, &worker, &mut |event| {
        if let Some(sender) = events.lock().unwrap().as_ref() {
            if sender.send(event).is_err() {
                worker.cancel();
            }
        }
    })?;
    if data.root.unreadable
        || volume(&root) != Some(serial)
        || !authorize(&root)
        || std::fs::canonicalize(p).map_err(|_| "unavailable")? != before
    {
        return Err("changed".into());
    }
    Ok((data, started.elapsed().as_millis() as u64))
}

#[tauri::command]
async fn start(state: State<'_, Shared>, root: String, progress: Channel<Value>) -> Answer<Value> {
    let (job, boot) = {
        let mut session = state.lock().unwrap();
        if session.job.is_some() {
            return Err("busy".into());
        }
        if !(session.roots.contains(&root)
            || session
                .report
                .as_ref()
                .is_some_and(|r| node(&r.root, &root).is_some()))
            || !authorize(&root)
        {
            return Err("protected".into());
        }
        if session.boot.as_ref().is_some_and(|b| b.root != root) {
            return Err("busy".into());
        }
        let boot = session.boot.take();
        let job = boot.as_ref().map(|b| b.job.clone()).unwrap_or_default();
        session.job = Some(job.clone());
        (job, boot)
    };
    let worker = job.clone();
    let outcome = tauri::async_runtime::spawn_blocking(move || {
        if let Some(b) = boot {
            *b.events.lock().unwrap() = Some(progress);
            b.task.join().map_err(|_| "worker")?
        } else {
            run_scan(root, worker, &Mutex::new(Some(progress)))
        }
    })
    .await;
    let mut session = state.lock().unwrap();
    session.job = None;
    if job.cancelled() {
        return Ok(json!({"ok":false,"cancelled":true}));
    }
    let (data, elapsed) = outcome.map_err(|_| "worker")??;
    session.roots.insert(data.root.path.clone());
    session.revision += 1;
    let reply = snapshot(&data, elapsed, session.revision);
    session.report = Some(Arc::new(data));
    Ok(reply)
}
#[tauri::command]
fn tree(state: State<Shared>, target: String, revision: u64) -> Answer<Value> {
    let session = state.lock().unwrap();
    if session.revision != revision {
        return Err("stale".into());
    }
    let child = session
        .report
        .as_ref()
        .and_then(|r| node(&r.root, &target))
        .ok_or("unknown")?;
    Ok(json!({"ok":true,"node":view(child,4)}))
}
#[tauri::command]
fn reveal(state: State<Shared>, target: String) -> Answer<()> {
    let session = state.lock().unwrap();
    let r = session.report.as_ref().ok_or("unavailable")?;
    let known = node(&r.root, &target).is_some()
        || r.largest.iter().any(|f| f.path == target)
        || r.size_groups
            .iter()
            .any(|(_, files)| files.contains(&target));
    if !known || !authorize(&target) {
        return Err("protected".into());
    }
    let exe = PathBuf::from(std::env::var_os("SystemRoot").ok_or("system")?).join("explorer.exe");
    std::process::Command::new(exe)
        .arg(format!("/select,{target}"))
        .creation_flags(0x08000000)
        .spawn()
        .map_err(|_| "open")?;
    Ok(())
}
fn hash_groups(data: &Report, job: &Control, progress: &Channel<Value>) -> Value {
    let mut candidates = data.size_groups.iter().collect::<Vec<_>>();
    candidates.sort_by_key(|(size, paths)| {
        std::cmp::Reverse(size.saturating_mul(paths.len().saturating_sub(1) as u64))
    });
    candidates.truncate(400);
    let mut groups = vec![];
    let mut wasted = 0u64;
    for (i, (size, paths)) in candidates.iter().enumerate() {
        let mut heads: HashMap<String, Vec<&String>> = HashMap::new();
        for p in paths {
            if !job.active() {
                return json!({"ok":false,"cancelled":true});
            }
            if !authorize(p) {
                continue;
            }
            if let Some(Value::String(h)) =
                scan::hash_with(&json!({"path":p,"size":size,"head":true}), &|| job.active())
            {
                heads.entry(h).or_default().push(p);
            }
        }
        for matches in heads.values().filter(|m| m.len() > 1) {
            let mut full: HashMap<String, Vec<&String>> = HashMap::new();
            for &p in matches {
                if !job.active() {
                    return json!({"ok":false,"cancelled":true});
                }
                if !authorize(p) {
                    continue;
                }
                if let Some(Value::String(h)) =
                    scan::hash_with(&json!({"path":p,"size":size,"head":false}), &|| {
                        job.active()
                    })
                {
                    full.entry(h).or_default().push(p);
                }
            }
            for files in full.values().filter(|m| m.len() > 1) {
                let savings = *size * (files.len() as u64 - 1);
                wasted += savings;
                groups.push(json!({"paths":files,"size":size,"wasted":savings,"protected":files}));
            }
        }
        if progress
            .send(json!({"done":i+1,"total":candidates.len()}))
            .is_err()
        {
            job.cancel();
        }
    }
    groups.sort_by_key(|g| std::cmp::Reverse(g["wasted"].as_u64()));
    json!({"ok":true,"groups":groups,"wasted":wasted})
}
#[tauri::command]
async fn duplicates(
    state: State<'_, Shared>,
    revision: u64,
    progress: Channel<Value>,
) -> Answer<Value> {
    let shared = state.inner().clone();
    let job = Arc::new(Control::default());
    let data = {
        let mut s = shared.lock().unwrap();
        if s.revision != revision || s.job.is_some() {
            return Err("busy".into());
        }
        let d = s.report.clone().ok_or("missing")?;
        s.job = Some(job.clone());
        d
    };
    let result =
        tauri::async_runtime::spawn_blocking(move || hash_groups(&data, &job, &progress)).await;
    shared.lock().unwrap().job = None;
    result.map_err(|_| "worker".into())
}
#[tauri::command]
async fn to_tray(window: WebviewWindow, state: State<'_, Shared>, ui: String) -> Answer<()> {
    {
        let mut s = state.lock().unwrap();
        // Preserve the only copy of the snapshots when a session is large
        // or a job is still producing progress for the existing webview.
        if s.job.is_some() || ui.len() > 4 * 1024 * 1024 {
            return window.hide().map_err(|_| "window".into());
        }
        s.ui = Some(ui);
    }
    let app = window.app_handle().clone();
    window.destroy().map_err(|_| "window".to_string())?;
    if std::env::args().any(|a| a == "--verify-reopen") {
        tauri::async_runtime::spawn_blocking(move || {
            std::thread::sleep(std::time::Duration::from_millis(1800));
            reopen(&app);
        });
    }
    Ok(())
}
// Only the local initial document can receive a completed report. Encode
// it as inert text, never executable JavaScript or a URL. Large sessions
// and in-flight scans continue through the regular commands.
fn build_window(app: &AppHandle) -> tauri::Result<WebviewWindow> {
    let state = app.state::<Shared>().inner().clone();
    tauri::WebviewWindowBuilder::from_config(app, &app.config().app.windows[0])?
        .on_web_resource_request(move |request, response| {
            if !matches!(request.uri().path(), "/" | "/index.html")
                || !response.status().is_success()
            {
                return;
            }
            let Ok(html) = std::str::from_utf8(response.body()) else {
                return;
            };
            let marker = "DW_INITIAL_STATE";
            if !html.contains(marker) {
                return;
            }
            let mut s = state.lock().unwrap();
            if s.ui.is_some()
                || s.report.is_some()
                || s.boot.as_ref().is_some_and(|b| !b.task.is_finished())
            {
                return;
            }
            let json = take_initial(&mut s).to_string();
            if json.len() > 262144 {
                return;
            }
            let text = json
                .replace('&', "&amp;")
                .replace('<', "&lt;")
                .replace('>', "&gt;");
            let markup = html.replacen(marker, &text, 1);
            *response.body_mut() = std::borrow::Cow::Owned(markup.into_bytes());
            response.headers_mut().remove("Content-Length");
            response
                .headers_mut()
                .insert("Cache-Control", "no-store".parse().unwrap());
        })
        .build()
}
fn reopen(app: &AppHandle) {
    if let Some(w) = app.get_webview_window("main") {
        let _ = w.show();
        let _ = w.unminimize();
        let _ = w.set_focus();
    } else {
        let handle = app.clone();
        tauri::async_runtime::spawn(async move {
            let _ = build_window(&handle);
        });
    }
}
fn main() {
    analysis::configure_pool();
    let mut session = Session::default();
    if let Some(arg) = std::env::args().skip_while(|x| x != "--open").nth(1) {
        if authorize(&arg) && Path::new(&arg).is_dir() {
            session.roots.insert(arg.clone());
            session.boot = BootScan::launch(arg.clone());
            session.opened = Some(arg);
        }
    }
    tauri::Builder::default()
        .manage(Arc::new(Mutex::new(session)))
        .setup(|app| {
            build_window(app.handle())?;
            let open = MenuItem::with_id(app, "open", "DiskWarden Preview", true, None::<&str>)?;
            let close = MenuItem::with_id(app, "quit", "結束 / Quit", true, None::<&str>)?;
            let menu = Menu::with_items(app, &[&open, &close])?;
            TrayIconBuilder::new()
                .icon(app.default_window_icon().unwrap().clone())
                .menu(&menu)
                .show_menu_on_left_click(false)
                .tooltip("DiskWarden Preview")
                .on_menu_event(|app, event| match event.id.as_ref() {
                    "quit" => app.exit(0),
                    "open" => reopen(app),
                    _ => {}
                })
                .on_tray_icon_event(|tray, event| {
                    if let TrayIconEvent::Click {
                        button: MouseButton::Left,
                        button_state: MouseButtonState::Up,
                        ..
                    } = event
                    {
                        reopen(tray.app_handle());
                    }
                })
                .build(app)?;
            Ok(())
        })
        .invoke_handler(tauri::generate_handler![
            inventory, choose, drives, start, control, tree, duplicates, initial, reveal, ready,
            to_tray
        ])
        .build(tauri::generate_context!())
        .expect("DiskWarden preview")
        .run(|app, event| {
            if let tauri::RunEvent::ExitRequested {
                api, code: None, ..
            } = event
            {
                if app.state::<Shared>().lock().unwrap().ui.is_some() {
                    api.prevent_exit();
                }
            }
        });
}
