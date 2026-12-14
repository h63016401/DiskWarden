//! Metadata-only sampler. No content streams, per-file hashes or persistent service.
use crate::scan::{local, REMOTE, REPARSE};
use serde_json::{json, Value};
use std::{
    collections::BTreeMap,
    os::windows::ffi::OsStrExt,
    path::Path,
    time::{Duration, Instant},
};
use windows_sys::Win32::{
    Foundation::{
        GetLastError, ERROR_FILE_NOT_FOUND, ERROR_NO_MORE_FILES, HANDLE, INVALID_HANDLE_VALUE,
    },
    Storage::FileSystem::{FindClose, FindFirstFileW, FindNextFileW, WIN32_FIND_DATAW},
};
struct Search(HANDLE);
impl Drop for Search {
    fn drop(&mut self) {
        unsafe {
            FindClose(self.0);
        }
    }
}
fn first(path: &Path) -> Result<(Search, WIN32_FIND_DATAW), u32> {
    let wide: Vec<u16> = path.as_os_str().encode_wide().chain([0]).collect();
    let mut data = WIN32_FIND_DATAW::default();
    let handle = unsafe { FindFirstFileW(wide.as_ptr(), &mut data) };
    if handle == INVALID_HANDLE_VALUE {
        return Err(unsafe { GetLastError() });
    }
    Ok((Search(handle), data))
}
pub fn cloud(path: &Path) -> bool {
    first(path).is_ok_and(|(_, row)| row.dwFileAttributes & REPARSE != 0 && !linked(&row))
}
fn linked(row: &WIN32_FIND_DATAW) -> bool {
    row.dwFileAttributes & REPARSE != 0 && row.dwReserved0 & 0xffff0fff != 0x9000001a
}
fn measure(root: &str, split: bool, limit: usize, deadline: Instant) -> Option<Value> {
    let path = local(root)?;
    if root.len() < 4 || root.contains('\0') || root.contains(['*', '?']) {
        return None;
    }
    let base = std::path::PathBuf::from(format!(r"\\?\{}", path.display()));
    let mut children = BTreeMap::<String, u64>::new();
    let (mut local_bytes, mut online, mut pinned, mut files) = (0u64, 0u64, 0u64, 0usize);
    // A parent junction is as significant as a link at the selected root.
    let mut partial = base
        .ancestors()
        .skip(1)
        .take_while(|p| p.parent().is_some())
        .any(|p| first(p).map_or(true, |(_, row)| linked(&row)));
    let mut remaining = limit;
    let mut stack = if partial {
        Vec::new()
    } else {
        vec![(base, None::<String>)]
    };
    'walk: while let Some((dir, child)) = stack.pop() {
        if Instant::now() >= deadline {
            partial = true;
            break;
        }
        let Ok((_, entry)) = first(&dir) else {
            partial = true;
            continue;
        };
        if linked(&entry) || entry.dwFileAttributes & 16 == 0 {
            partial = true;
            continue;
        }
        let (search, mut row) = match first(&dir.join("*")) {
            Ok(val) => val,
            Err(ERROR_FILE_NOT_FOUND) => continue,
            Err(_) => {
                partial = true;
                continue;
            }
        };
        loop {
            let n = row.cFileName.iter().position(|&x| x == 0)?;
            let name = String::from_utf16(&row.cFileName[..n]).ok()?;
            if name != "." && name != ".." && !linked(&row) {
                if remaining == 0 || (remaining % 256 == 0 && Instant::now() >= deadline) {
                    partial = true;
                    break 'walk;
                }
                remaining -= 1;
                let attr = row.dwFileAttributes;
                if attr & 16 != 0 {
                    let next = if split && child.is_none() {
                        children.entry(name.clone()).or_default();
                        Some(name.clone())
                    } else {
                        child.clone()
                    };
                    stack.push((dir.join(&name), next));
                } else {
                    let size = (u64::from(row.nFileSizeHigh) << 32) | u64::from(row.nFileSizeLow);
                    files += 1;
                    if attr & REMOTE != 0 {
                        online = online.checked_add(size)?;
                    } else {
                        if attr & 0x80000 != 0 {
                            pinned = pinned.checked_add(size)?;
                        } else {
                            local_bytes = local_bytes.checked_add(size)?;
                        }
                        if let Some(ref key) = child {
                            let total = children.get_mut(key)?;
                            *total = total.checked_add(size)?;
                        }
                    }
                }
            }
            if unsafe { FindNextFileW(search.0, &mut row) } == 0 {
                if unsafe { GetLastError() } != ERROR_NO_MORE_FILES {
                    partial = true;
                }
                break;
            }
        }
    }
    let folders: Vec<Value> = children
        .into_iter()
        .map(|(name, size)| json!({"name":name,"local":size}))
        .collect();
    let size = local_bytes.checked_add(online)?.checked_add(pinned)?;
    Some(
        json!({"path":root,"local":local_bytes,"online":online,"pinned":pinned,"files":files,
        "size":size,"partial":partial,"children":folders}),
    )
}

pub fn sample(req: &Value) -> Option<Value> {
    let roots = req["roots"].as_array()?;
    if roots.len() > 80 {
        return None;
    }
    let deadline = Instant::now() + Duration::from_secs(30);
    let limit = req["limit"].as_u64().unwrap_or(120000).min(120000) as usize;
    let split = req["split"].as_bool()?;
    roots
        .iter()
        .map(|p| measure(p.as_str()?, split, limit, deadline))
        .collect::<Option<Vec<_>>>()
        .map(Value::Array)
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn skip_other_reparse_points() {
        let mut file = WIN32_FIND_DATAW {
            dwFileAttributes: REPARSE,
            dwReserved0: 0xa0000003,
            ..Default::default()
        };
        assert!(linked(&file));
        file.dwReserved0 = 0x9000101a;
        assert!(!linked(&file));
    }
}
