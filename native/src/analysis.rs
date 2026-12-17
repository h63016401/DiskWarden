//! Read-only volume walk. Neither this module nor its progress messages grant write access.
use crate::scan::{self, Entry, REMOTE, REPARSE};
use rayon::prelude::*;
use serde::Serialize;
use serde_json::{json, Value};
use sha2::{Digest, Sha256};
use std::{
    collections::{HashMap, HashSet},
    path::Path,
    sync::atomic::{AtomicBool, Ordering},
    time::{Duration, Instant},
};

#[derive(Default)]
pub struct Control {
    cancelled: AtomicBool,
    paused: AtomicBool,
}
impl Control {
    pub fn cancel(&self) {
        self.cancelled.store(true, Ordering::Release);
    }
    pub fn pause(&self, b: bool) {
        self.paused.store(b, Ordering::Release);
    }
    pub fn cancelled(&self) -> bool {
        self.cancelled.load(Ordering::Acquire)
    }
    pub fn active(&self) -> bool {
        while self.paused.load(Ordering::Acquire) && !self.cancelled.load(Ordering::Acquire) {
            std::thread::sleep(Duration::from_millis(12));
        }
        !self.cancelled.load(Ordering::Acquire)
    }
}

#[derive(Default, Serialize)]
pub struct Node {
    pub name: String,
    pub path: String,
    pub size: u64,
    pub allocated: u64,
    pub files: u64,
    pub links: u64,
    pub sparse: u64,
    pub cloud: u64,
    pub partial: bool,
    pub unreadable: bool,
    pub children: Vec<Node>,
    #[serde(skip)]
    newest: u64,
    #[serde(skip)]
    unsafe_project: bool,
}

#[derive(Serialize)]
pub struct Large {
    pub path: String,
    pub size: u64,
    pub mtime: u64,
    pub linked: bool,
    pub protected: bool,
}
#[derive(Serialize)]
pub struct Project {
    pub path: String,
    pub project: String,
    pub kind: &'static str,
    pub scope: String,
    pub size: u64,
    pub files: u64,
    pub mtime: u64,
    pub protected: bool,
}
#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Report {
    pub root: Node,
    pub largest: Vec<Large>,
    pub projects: Vec<Project>,
    pub size_groups: Vec<(u64, Vec<String>)>,
    pub types: Vec<(String, u64, u64)>,
    pub dirs: u64,
}
struct Walk<'a> {
    control: &'a Control,
    progress: &'a mut dyn FnMut(Value),
    start: Instant,
    last: Instant,
    previews: usize,
    top: usize,
    files: u64,
    dirs: u64,
    bytes: u64,
    seen: HashSet<String>,
    members: Vec<[u8; 32]>,
    largest: Vec<Large>,
    projects: Vec<Project>,
    groups: HashMap<u64, Vec<String>>,
    types: HashMap<String, (u64, u64)>,
}
fn excluded(path: &Path, name: &str) -> bool {
    if matches!(
        name,
        "System Volume Information"
            | "$Recycle.Bin"
            | "$RECYCLE.BIN"
            | "Config.Msi"
            | "Recovery"
            | "DumpStack.log.tmp"
    ) {
        return true;
    }
    let lower = path.to_string_lossy().to_ascii_lowercase();
    lower.ends_with(r"\appdata\local\application data")
        || lower.ends_with(r"\appdata\local\history")
        || lower
            .get(2..)
            .is_some_and(|p| p == r"\windows\csc" || p.starts_with(r"\windows\serviceprofiles"))
}

impl Walk<'_> {
    fn tick(&mut self, path: &str, branch: Option<&Node>) {
        let mut data = json!({"files":self.files,"bytes":self.bytes,"dirs":self.dirs,"current":path,"elapsedMs":self.start.elapsed().as_millis()});
        if let Some(b) = branch {
            data["branch"] = json!({"path":b.path,"size":b.size,"files":b.files,"partial":b.partial,
              "children":b.children.iter().take(8).map(|n|json!({"name":n.name,"size":n.size})).collect::<Vec<_>>()});
            self.previews += 1;
        }
        (self.progress)(data);
        self.last = Instant::now();
    }
    fn file(&mut self, node: &mut Node, dir: &Path, e: Entry, in_project: bool) {
        let offline = e.flags & REMOTE != 0;
        let (size, allocated, mtime, nlink, id) = match e.info {
            Some(info) => info,
            None if offline => (e.logical, 0, e.mtime, 1, String::new()),
            None => {
                node.partial = true;
                node.unsafe_project = true;
                return;
            }
        };
        if in_project {
            if self.members.len() >= 300000 {
                node.unsafe_project = true;
            } else {
                let path = dir.join(&e.name);
                let record = format!("{}\0{}\0{}\0{}", path.to_string_lossy(), id, size, mtime);
                self.members.push(Sha256::digest(record.as_bytes()).into());
            }
        }
        let linked = nlink > 1;
        if linked {
            node.unsafe_project = true;
            if !self.seen.insert(id) {
                node.links += 1;
                return;
            }
        }
        if offline {
            node.cloud += 1;
            node.unsafe_project = true;
        } else if e.flags & 0x200 != 0 {
            node.sparse += 1;
        }
        node.size += size;
        node.allocated += allocated;
        node.files += 1;
        node.newest = node.newest.max(mtime);
        self.bytes += size;
        self.files += 1;
        let ext = Path::new(&e.name)
            .extension()
            .map(|x| format!(".{}", x.to_string_lossy().to_lowercase()))
            .unwrap_or_default();
        let slot = self.types.entry(ext).or_default();
        slot.0 += size;
        slot.1 += 1;
        let candidate = !linked && !offline && size >= 1048576;
        let big = self.top > 0
            && (self.largest.len() < self.top
                || self.largest.last().is_some_and(|l| l.size < size));
        if candidate || big {
            let p = dir.join(e.name).to_string_lossy().into_owned();
            if candidate {
                self.groups.entry(size).or_default().push(p.clone());
            }
            if big {
                let at = self.largest.partition_point(|row| row.size >= size);
                self.largest.insert(
                    at,
                    Large {
                        path: p,
                        size,
                        mtime,
                        linked,
                        protected: offline || linked,
                    },
                );
                self.largest.truncate(self.top);
            }
        }
    }
    fn walk(
        &mut self,
        dir: &Path,
        rows: Option<Vec<Entry>>,
        depth: usize,
        in_project: bool,
    ) -> Node {
        let mut node = Node {
            path: dir.to_string_lossy().into_owned(),
            name: dir
                .file_name()
                .unwrap_or(dir.as_os_str())
                .to_string_lossy()
                .into_owned(),
            ..Default::default()
        };
        let Some(rows) = rows.filter(|_| depth < 192) else {
            node.partial = true;
            node.unreadable = true;
            return node;
        };
        self.dirs += 1;
        let mut subdirs = Vec::new();
        let mut linked = Vec::new();
        for e in rows {
            if !self.control.active() {
                node.partial = true;
                return node;
            }
            if e.name.eq_ignore_ascii_case(".git") {
                node.unsafe_project = true;
            }
            if e.flags & REPARSE != 0 {
                node.unsafe_project = true;
                continue;
            }
            if e.flags & 16 != 0 {
                let child = dir.join(&e.name);
                if excluded(&child, &e.name) {
                    node.unsafe_project = true;
                    continue;
                }
                subdirs.push((child, if in_project { None } else { e.project }));
            } else if e.info.as_ref().is_some_and(|s| s.3 > 1) {
                // Attribute links in the original enumeration order even
                // though sibling directory metadata is prefetched.
                linked.push((subdirs.len(), e));
            } else {
                self.file(&mut node, dir, e, in_project);
            }
            if self.last.elapsed() > Duration::from_millis(120) {
                self.tick(&node.path, None);
            }
        }
        let mut links = linked.into_iter().peekable();
        let mut index = 0;
        // Prefetch a bounded set of siblings. Merge in directory order so a
        // hard link cannot be attributed twice or change owners between runs.
        for batch in subdirs.chunks(if depth < 4 { 12 } else { 2 }) {
            if !self.control.active() {
                break;
            }
            let ctl = self.control;
            let listed: Vec<_> = batch
                .par_iter()
                .map(|(path, _)| {
                    if ctl.active() {
                        scan::list(path, &|| ctl.active())
                    } else {
                        None
                    }
                })
                .collect();
            for ((p, kind), entries) in batch.iter().zip(listed) {
                if !self.control.active() {
                    break;
                }
                while links.peek().is_some_and(|(at, _)| *at == index) {
                    self.file(&mut node, dir, links.next().unwrap().1, in_project);
                }
                index += 1;
                if kind.is_some() {
                    self.members.clear();
                }
                let child = self.walk(p, entries, depth + 1, in_project || kind.is_some());
                node.files += child.files;
                node.size += child.size;
                node.allocated += child.allocated;
                node.sparse += child.sparse;
                node.links += child.links;
                node.cloud += child.cloud;
                node.partial |= child.partial;
                node.unsafe_project |= child.unsafe_project;
                node.newest = node.newest.max(child.newest);
                if child.size > 0 {
                    if let Some(kind) = kind {
                        self.members.sort_unstable();
                        let mut digest = Sha256::new();
                        for member in self.members.drain(..) {
                            digest.update(member);
                        }
                        self.projects.push(Project {
                            scope: format!("{:x}", digest.finalize()),
                            path: child.path.clone(),
                            project: node.path.clone(),
                            kind,
                            files: child.files,
                            size: child.size,
                            mtime: child.newest,
                            protected: child.partial || child.unsafe_project,
                        });
                    }
                    if self.previews < 150
                        && (depth == 0
                            || self.previews < 8
                            || self.last.elapsed() > Duration::from_millis(100))
                    {
                        self.tick(&node.path, Some(&child));
                    }
                }
                if child.size > 0 || child.partial || child.links > 0 {
                    node.children.push(child);
                }
            }
        }
        for (_, entry) in links {
            self.file(&mut node, dir, entry, in_project);
        }
        node.children.sort_by_key(|c| std::cmp::Reverse(c.size));
        node
    }
}

pub fn analyze(
    path: &str,
    top: usize,
    control: &Control,
    progress: &mut dyn FnMut(Value),
) -> Result<Report, &'static str> {
    let dir = scan::local(path).ok_or("scope")?;
    if !control.active() {
        return Err("cancelled");
    }
    let start = Instant::now();
    let mut w = Walk {
        control,
        progress,
        start,
        last: start,
        previews: 0,
        top: top.min(2000),
        files: 0,
        dirs: 0,
        bytes: 0,
        seen: HashSet::new(),
        members: Vec::new(),
        largest: vec![],
        projects: vec![],
        groups: HashMap::new(),
        types: HashMap::new(),
    };
    let root = w.walk(dir, scan::list(dir, &|| control.active()), 0, false);
    if !control.active() {
        return Err("cancelled");
    }
    w.projects.sort_by_key(|p| std::cmp::Reverse(p.size));
    w.projects.truncate(500);
    let mut groups: Vec<_> = w
        .groups
        .into_iter()
        .filter(|(_, paths)| paths.len() > 1)
        .collect();
    groups.sort_by_key(|g| std::cmp::Reverse(g.0));
    let mut types: Vec<_> = w
        .types
        .into_iter()
        .map(|(ext, (bytes, count))| (ext, bytes, count))
        .collect();
    types.sort_by(|a, b| b.1.cmp(&a.1).then_with(|| a.0.cmp(&b.0)));
    Ok(Report {
        root,
        largest: w.largest,
        projects: w.projects,
        size_groups: groups,
        types,
        dirs: w.dirs,
    })
}

pub fn configure_pool() {
    let _ = rayon::ThreadPoolBuilder::new()
        .num_threads(4)
        .build_global();
}
