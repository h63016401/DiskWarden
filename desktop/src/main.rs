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
    let mut session = state.lock().unwrap();
    json!({"ui":session.ui.take(),"path":session.opened.take(),"last":session.report.as_ref().map(|r|snapshot(r,0,session.revision))})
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
#[tauri::command]
async fn start(state: State<'_, Shared>, root: String, progress: Channel<Value>) -> Answer<Value> {
    let shared = state.inner().clone();
    let job = Arc::new(Control::default());
    {
        let mut session = shared.lock().unwrap();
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
        session.job = Some(job.clone());
    }
    let started = Instant::now();
    let worker = job.clone();
    let outcome = tauri::async_runtime::spawn_blocking(move || {
        let p = Path::new(&root);
        let serial = volume(&root).ok_or("volume")?;
        let before = std::fs::canonicalize(p).map_err(|_| "unavailable")?;
        let data = analysis::analyze(&root, 200, &worker, &mut |event| {
            if progress.send(event).is_err() {
                worker.cancel();
            }
        })?;
        if volume(&root) != Some(serial)
            || !authorize(&root)
            || std::fs::canonicalize(p).map_err(|_| "unavailable")? != before
        {
            return Err("changed");
        }
        Ok(data)
    })
    .await;
    let mut session = shared.lock().unwrap();
    session.job = None;
    if job.cancelled() {
        return Ok(json!({"ok":false,"cancelled":true}));
    }
    let data = outcome.map_err(|_| "worker")??;
    if data.root.unreadable {
        return Err("unavailable".into());
    }
    session.roots.insert(data.root.path.clone());
    session.revision += 1;
    let reply = snapshot(
        &data,
        started.elapsed().as_millis() as u64,
        session.revision,
    );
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
fn reopen(app: &AppHandle) {
    if let Some(w) = app.get_webview_window("main") {
        let _ = w.show();
        let _ = w.unminimize();
        let _ = w.set_focus();
    } else {
        let handle = app.clone();
        tauri::async_runtime::spawn(async move {
            let cfg = &handle.config().app.windows[0];
            if let Ok(builder) = tauri::WebviewWindowBuilder::from_config(&handle, cfg) {
                let _ = builder.build();
            }
        });
    }
}
fn main() {
    analysis::configure_pool();
    let mut session = Session::default();
    if let Some(arg) = std::env::args().skip_while(|x| x != "--open").nth(1) {
        if authorize(&arg) && Path::new(&arg).is_dir() {
            session.roots.insert(arg.clone());
            session.opened = Some(arg);
        }
    }
    tauri::Builder::default()
        .manage(Arc::new(Mutex::new(session)))
        .setup(|app| {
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
            choose, drives, start, control, tree, duplicates, initial, reveal, ready, to_tray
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
