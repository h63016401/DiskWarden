use serde::Serialize;
use serde_json::{json, Value};
use sha2::{Digest, Sha256};
use std::{
    fs::{self, File, OpenOptions},
    io::Read,
    os::windows::{
        fs::{MetadataExt, OpenOptionsExt},
        io::AsRawHandle,
    },
    path::Path,
};
use windows_sys::Win32::Storage::FileSystem::{
    FileStandardInfo, GetFileInformationByHandle, GetFileInformationByHandleEx,
    BY_HANDLE_FILE_INFORMATION, FILE_FLAG_OPEN_REPARSE_POINT, FILE_READ_ATTRIBUTES,
    FILE_STANDARD_INFO,
};

pub const REMOTE: u32 = 0x441000;
pub const REPARSE: u32 = 0x400;

pub fn local(s: &str) -> Option<&Path> {
    let p = Path::new(s);
    let b = s.as_bytes();
    (b.len() >= 3
        && b[0].is_ascii_alphabetic()
        && b[1] == b':'
        && b[2] == b'\\'
        && !s[2..].contains(':')
        && !s.split(['\\', '/']).any(|x| x == ".." || x == ".")
        && p.is_absolute())
    .then_some(p)
}

#[derive(Serialize)]
pub(crate) struct Entry {
    pub name: String,
    pub flags: u32,
    pub project: Option<&'static str>,
    pub info: Option<(u64, u64, u64, u32, String)>,
    #[serde(skip)]
    pub logical: u64,
    #[serde(skip)]
    pub mtime: u64,
}

fn standard(file: &File) -> Option<FILE_STANDARD_INFO> {
    let mut size = FILE_STANDARD_INFO::default();
    // The file stays open and the output struct has exactly the requested size.
    let ok = unsafe {
        GetFileInformationByHandleEx(
            file.as_raw_handle(),
            FileStandardInfo,
            (&mut size as *mut FILE_STANDARD_INFO).cast(),
            std::mem::size_of_val(&size) as u32,
        )
    };
    (ok != 0
        && size.AllocationSize >= 0
        && size.EndOfFile >= 0
        && !size.Directory
        && !size.DeletePending)
        .then_some(size)
}
fn identity(file: &File) -> Option<BY_HANDLE_FILE_INFORMATION> {
    let mut info = BY_HANDLE_FILE_INFORMATION::default();
    let ok = unsafe { GetFileInformationByHandle(file.as_raw_handle(), &mut info) };
    (ok != 0 && info.dwFileAttributes & REPARSE == 0).then_some(info)
}
fn stats(path: &Path) -> Option<(u64, u64, u64, u32, String)> {
    let f = OpenOptions::new()
        .access_mode(FILE_READ_ATTRIBUTES)
        .custom_flags(FILE_FLAG_OPEN_REPARSE_POINT)
        .open(path)
        .ok()?;
    let size = standard(&f)?;
    let raw = identity(&f)?;
    let id = (u64::from(raw.nFileIndexHigh) << 32) | u64::from(raw.nFileIndexLow);
    if id == 0 || raw.nNumberOfLinks == 0 {
        return None;
    }
    let mt = (u64::from(raw.ftLastWriteTime.dwHighDateTime) << 32)
        | u64::from(raw.ftLastWriteTime.dwLowDateTime);
    Some((
        size.EndOfFile as u64,
        size.AllocationSize as u64,
        mt.saturating_sub(116444736000000000) / 10000,
        raw.nNumberOfLinks,
        format!("{}:{}", raw.dwVolumeSerialNumber, id),
    ))
}
pub fn directory(req: &Value) -> Option<Value> {
    let dir = local(req["path"].as_str()?)?;
    let flags = fs::symlink_metadata(dir).ok()?.file_attributes();
    if flags & REMOTE != 0 || (flags & REPARSE != 0 && !crate::watch::cloud(dir)) {
        return Some(json!({"blocked":true}));
    }
    serde_json::to_value(list(dir, &|| true)?).ok()
}

pub(crate) fn list(dir: &Path, active: &(impl Fn() -> bool + Sync)) -> Option<Vec<Entry>> {
    use rayon::prelude::*;
    let attr = fs::symlink_metadata(dir).ok()?.file_attributes();
    if attr & REMOTE != 0 || (attr & REPARSE != 0 && !crate::watch::cloud(dir)) {
        return None;
    }
    let mut rows = Vec::new();
    for e in fs::read_dir(dir).ok()? {
        let e = e.ok()?;
        let name = e.file_name().into_string().ok()?;
        if rows.len() % 128 == 0 && !active() {
            return None;
        }
        let metadata = e.metadata().ok()?;
        let mut flags = metadata.file_attributes();
        // Preserve placeholder sizes in the analysis tree. Cloud files are
        // counted by metadata only and still rejected by the hashing path.
        if flags & REPARSE != 0 && crate::watch::cloud(&e.path()) {
            flags &= !REPARSE;
        }
        rows.push(Entry {
            name,
            flags,
            info: None,
            logical: metadata.file_size(),
            mtime: metadata
                .last_write_time()
                .saturating_sub(116444736000000000)
                / 10000,
            project: None,
        });
        if rows.len() > 100000 {
            return None;
        }
    }
    let inspect = |row: &mut Entry| {
        if row.flags & (0x10 | REPARSE | REMOTE) == 0 && active() {
            row.info = stats(&dir.join(&row.name));
        }
    };
    if rows.len() >= 64 {
        rows.par_iter_mut().with_min_len(16).for_each(inspect);
    } else {
        rows.iter_mut().for_each(inspect);
    }
    let cargo = rows
        .iter()
        .any(|e| e.name == "Cargo.toml" && e.flags & (0x10 | REPARSE) == 0);
    let pom = rows
        .iter()
        .any(|e| e.name == "pom.xml" && e.flags & (0x10 | REPARSE) == 0);
    for e in &mut rows {
        if e.flags & (0x10 | REPARSE) == 0x10 {
            e.project = crate::developer::project(&e.name, cargo, pom);
        }
    }
    Some(rows)
}

pub fn hash(req: &Value) -> Option<Value> {
    hash_with(req, &|| true)
}
pub fn hash_with(req: &Value, active: &dyn Fn() -> bool) -> Option<Value> {
    let path = local(req["path"].as_str()?)?;
    let size = req["size"].as_u64()?;
    let head = req["head"].as_bool()?;
    let blocked = || Some(Value::Null);
    let Ok(before) = fs::symlink_metadata(path) else {
        return blocked();
    };
    if before.file_attributes() & (REMOTE | REPARSE | 0x10) != 0 || before.len() != size {
        return blocked();
    }
    // Deny concurrent writers, do not follow a newly substituted link.
    let Ok(mut file) = OpenOptions::new()
        .read(true)
        .share_mode(1)
        .custom_flags(FILE_FLAG_OPEN_REPARSE_POINT)
        .open(path)
    else {
        return blocked();
    };
    let Some(info) = identity(&file) else {
        return blocked();
    };
    if info.nNumberOfLinks != 1
        || info.dwFileAttributes & REMOTE != 0
        || file.metadata().ok()?.len() != size
    {
        return blocked();
    }
    let mut remaining = if head { size.min(65536) } else { size };
    let mut digest = Sha256::new();
    let mut buffer = vec![0u8; 128 * 1024];
    while remaining > 0 {
        if !active() {
            return None;
        }
        let n = remaining.min(buffer.len() as u64) as usize;
        if file.read_exact(&mut buffer[..n]).is_err() {
            return blocked();
        }
        digest.update(&buffer[..n]);
        remaining -= n as u64;
    }
    Some(json!(format!("{:x}", digest.finalize())))
}
// Preserve input order, including inaccessible entries. Reject unsafe ancestors
// before obtaining an attribute set. No content stream is opened here.
pub fn attributes(req: &Value) -> Option<Value> {
    let paths = req["paths"].as_array()?;
    if paths.len() > 1024 {
        return None;
    }
    let mut parents = std::collections::HashMap::new();
    let rows: Vec<Value> = paths
        .iter()
        .map(|p| {
            let Some(file) = p.as_str().and_then(local) else {
                return Value::Null;
            };
            let Some(parent) = file.parent() else {
                return Value::Null;
            };
            let local_parent = *parents.entry(parent.to_path_buf()).or_insert_with(|| {
                parent.ancestors().all(|a| {
                    fs::symlink_metadata(a).is_ok_and(|st| {
                        st.is_dir() && st.file_attributes() & (REPARSE | REMOTE) == 0
                    })
                })
            });
            if !local_parent {
                return Value::Null;
            }
            let Ok(metadata) = fs::symlink_metadata(file) else {
                return Value::Null;
            };
            let mask = metadata.file_attributes();
            let state = if mask & REMOTE != 0 {
                "offline"
            } else if mask & (REPARSE | 16) != 0 {
                "protected"
            } else {
                "local"
            };
            json!([mask, state])
        })
        .collect();
    Some(Value::Array(rows))
}
// An exact 100-nanosecond change time is needed for the main process to
// re-verify identity with lstat. JSON numbers would lose low bits.
fn describe(p: &Path) -> Option<Value> {
    let attr = fs::symlink_metadata(p).ok()?.file_attributes();
    if attr & (REMOTE | REPARSE) != 0 {
        return Some(json!({"skip":true,"flags":attr}));
    }
    if attr & 16 != 0 {
        return Some(json!({"dir":true}));
    }
    let file = OpenOptions::new()
        .access_mode(FILE_READ_ATTRIBUTES)
        .custom_flags(FILE_FLAG_OPEN_REPARSE_POINT)
        .open(p)
        .ok()?;
    describe_handle(&file)
}

// The write-capable helper must compare metadata on the same handle it uses.
pub fn describe_handle(file: &File) -> Option<Value> {
    use windows_sys::Win32::Storage::FileSystem::{FileBasicInfo, FILE_BASIC_INFO};
    let raw = identity(file)?;
    let state = standard(file)?;
    let mut info = FILE_BASIC_INFO::default();
    let ok = unsafe {
        GetFileInformationByHandleEx(
            file.as_raw_handle(),
            FileBasicInfo,
            (&mut info as *mut FILE_BASIC_INFO).cast(),
            std::mem::size_of_val(&info) as u32,
        )
    };
    let ino = (u64::from(raw.nFileIndexHigh) << 32) | u64::from(raw.nFileIndexLow);
    if ok == 0
        || info.FileAttributes & (REMOTE | REPARSE | 16) != 0
        || ino == 0
        || state.NumberOfLinks == 0
    {
        return None;
    }
    let ns = |t: i64| ((i128::from(t) - 116444736000000000) * 100).to_string();
    Some(json!([
        raw.dwVolumeSerialNumber,
        ino.to_string(),
        state.EndOfFile,
        ns(info.LastWriteTime),
        ns(info.ChangeTime),
        state.NumberOfLinks
    ]))
}

pub fn metadata(req: &Value) -> Option<Value> {
    use rayon::prelude::*;
    let paths = req["paths"].as_array()?;
    if paths.len() > 512 {
        return None;
    }
    let rows: Vec<_> = paths
        .par_iter()
        .with_min_len(16)
        .map(|v| v.as_str().and_then(local).and_then(describe))
        .collect();
    Some(json!(rows))
}
