//! Only the standalone helper links this module. Its dedicated mode accepts
//! relative members of specific per-user caches from the main process.
use diskwarden_native::scan::{describe_handle, local, REMOTE, REPARSE};
use serde::Deserialize;
use serde_json::{json, Value};
use sha2::{Digest, Sha256};
use std::{
    fs::{self, OpenOptions},
    os::windows::{
        fs::{MetadataExt, OpenOptionsExt},
        io::AsRawHandle,
    },
    path::{Path, PathBuf},
};
use windows_sys::Win32::Storage::FileSystem::{
    FileDispositionInfo, GetFinalPathNameByHandleW, SetFileInformationByHandle, DELETE,
    FILE_DISPOSITION_INFO, FILE_FLAG_OPEN_REPARSE_POINT, FILE_READ_ATTRIBUTES,
};

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct Batch {
    v: u8,
    op: String,
    target: String,
    rows: Vec<(usize, String, String)>,
}
use diskwarden_native::cache_catalog::roots;
fn child(base: &Path, rel: &str) -> Option<PathBuf> {
    if rel.len() > 32000
        || rel.contains([':', '/', '\0', '?', '*'])
        || rel
            .split('\\')
            .any(|s| s.is_empty() || s.ends_with(['.', ' ']) || s.eq_ignore_ascii_case(".git"))
    {
        return None;
    }
    let file = base.join(rel);
    (file.starts_with(base) && file != base).then_some(file)
}
fn remove(file: &Path, stamp: &str) -> Result<u64, &'static str> {
    if stamp.len() != 64 || !stamp.bytes().all(|b| b.is_ascii_hexdigit()) {
        return Err("changed");
    }
    for p in file.ancestors() {
        let meta = fs::symlink_metadata(p).map_err(|e| {
            if e.kind() == std::io::ErrorKind::NotFound {
                "changed"
            } else {
                "locked"
            }
        })?;
        if meta.file_attributes() & (REMOTE | REPARSE) != 0
            || (p == file && !meta.is_file())
            || (p != file && !meta.is_dir())
        {
            return Err("changed");
        }
    }
    // Exclusive access keeps writers and renames from invalidating the final
    // comparison. Never fall back to an unlink by name.
    let handle = OpenOptions::new()
        .access_mode(DELETE | FILE_READ_ATTRIBUTES)
        .share_mode(0)
        .custom_flags(FILE_FLAG_OPEN_REPARSE_POINT)
        .open(file)
        .map_err(|_| "locked")?;
    let mut buf = vec![0u16; 32768];
    let len = unsafe {
        GetFinalPathNameByHandleW(
            handle.as_raw_handle(),
            buf.as_mut_ptr(),
            buf.len() as u32,
            0,
        )
    } as usize;
    if len == 0 || len >= buf.len() {
        return Err("locked");
    }
    let actual = String::from_utf16(&buf[..len]).map_err(|_| "changed")?;
    if actual.strip_prefix(r"\\?\") != file.to_str() {
        return Err("changed");
    }
    let meta = describe_handle(&handle).ok_or("changed")?;
    if meta[5] != 1 {
        return Err("changed");
    }
    let size = meta[2].as_u64().ok_or("changed")?;
    let key = meta
        .as_array()
        .ok_or("changed")?
        .iter()
        .map(|v| match v.as_str() {
            Some(text) => text.to_owned(),
            None => v.to_string(),
        })
        .collect::<Vec<_>>()
        .join(":");
    if format!("{:x}", Sha256::digest(key.as_bytes())) != stamp {
        return Err("changed");
    }
    let disposition = FILE_DISPOSITION_INFO { DeleteFile: true };
    // The pointer is to the documented struct for FileDispositionInfo and
    // remains valid until this synchronous call returns.
    let ok = unsafe {
        SetFileInformationByHandle(
            handle.as_raw_handle(),
            FileDispositionInfo,
            (&disposition as *const FILE_DISPOSITION_INFO).cast(),
            std::mem::size_of_val(&disposition) as u32,
        )
    };
    if ok == 0 {
        return Err("locked");
    }
    drop(handle);
    Ok(size)
}
pub fn batch(input: Value) -> Option<Value> {
    let batch: Batch = serde_json::from_value(input).ok()?;
    if batch.v != 1
        || batch.op != "removeReviewed"
        || batch.rows.len() > 128
        || batch.rows.is_empty()
    {
        return None;
    }
    let bases = roots(&batch.target)?;
    let base = std::env::var("LOCALAPPDATA").ok()?;
    let root = local(&base)?;
    let mut paths = Vec::new();
    for (idx, name, _) in &batch.rows {
        paths.push(child(&root.join(bases.get(*idx)?), name)?);
    }
    let (mut removed, mut changed, mut locked, mut freed) = (0, 0, 0, 0u64);
    for (path, (_, _, stamp)) in paths.iter().zip(&batch.rows) {
        match remove(path, stamp) {
            Ok(bytes) => {
                removed += 1;
                freed += bytes;
            }
            Err("changed") => changed += 1,
            Err(_) => locked += 1,
        }
    }
    Some(json!({"changed":changed,"locked":locked,"removed":removed,"freed":freed}))
}
#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn relative_only() {
        let cache = Path::new(r"C:\Cache");
        for bad in [
            r"..\doc",
            r".\doc",
            r"C:\doc",
            r"\doc",
            r"safe/../doc",
            "x:y",
            "",
            r"a\.git\config",
            r"x\..\a",
        ] {
            assert!(child(cache, bad).is_none());
        }
        assert_eq!(child(cache, r"data\1").unwrap(), cache.join(r"data\1"));
        assert!(roots("win.temp.user").is_none());
    }
}
