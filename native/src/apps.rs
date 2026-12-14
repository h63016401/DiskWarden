use crate::scan::{local, REMOTE, REPARSE};
use serde_json::{json, Value};
use std::{collections::BTreeSet, fs, os::windows::fs::MetadataExt};
use windows_sys::Win32::{
    Foundation::{CloseHandle, HANDLE, INVALID_HANDLE_VALUE},
    System::{
        Diagnostics::ToolHelp::{
            CreateToolhelp32Snapshot, Process32FirstW, Process32NextW, PROCESSENTRY32W,
            TH32CS_SNAPPROCESS,
        },
        Threading::{OpenProcess, QueryFullProcessImageNameW, PROCESS_QUERY_LIMITED_INFORMATION},
    },
};

struct Handle(HANDLE);
impl Drop for Handle {
    fn drop(&mut self) {
        unsafe {
            CloseHandle(self.0);
        }
    }
}

// Read only the image location. Never read command lines or terminate a process.
pub fn processes() -> Option<Value> {
    let snap = unsafe { CreateToolhelp32Snapshot(TH32CS_SNAPPROCESS, 0) };
    if snap == INVALID_HANDLE_VALUE {
        return None;
    }
    let snap = Handle(snap);
    let mut entry = PROCESSENTRY32W {
        dwSize: std::mem::size_of::<PROCESSENTRY32W>() as u32,
        ..Default::default()
    };
    if unsafe { Process32FirstW(snap.0, &mut entry) } == 0 {
        return None;
    }
    let mut paths = BTreeSet::new();
    let mut buf = vec![0u16; 32768];
    loop {
        let h = unsafe { OpenProcess(PROCESS_QUERY_LIMITED_INFORMATION, 0, entry.th32ProcessID) };
        if !h.is_null() {
            let h = Handle(h);
            let mut len = buf.len() as u32;
            if unsafe { QueryFullProcessImageNameW(h.0, 0, buf.as_mut_ptr(), &mut len) } != 0 {
                if let Ok(path) = String::from_utf16(&buf[..len as usize]) {
                    if local(&path).is_some() {
                        paths.insert(path);
                    }
                }
            }
        }
        if unsafe { Process32NextW(snap.0, &mut entry) } == 0 {
            break;
        }
    }
    Some(json!(paths))
}

// A partial inventory never authorizes removing an application directory.
pub fn leftovers(req: &Value) -> Option<Value> {
    let dir = local(req["path"].as_str()?)?;
    let mut names = Vec::new();
    let flags = fs::symlink_metadata(dir).ok()?.file_attributes();
    if flags & (REPARSE | REMOTE) != 0 {
        return Some(json!(false));
    }
    for row in fs::read_dir(dir).ok()? {
        let entry = row.ok()?;
        if entry.metadata().ok()?.file_attributes() & (REPARSE | REMOTE) != 0
            || names.len() >= 50000
        {
            return Some(json!(false));
        }
        names.push(entry.file_name().into_string().ok()?);
    }
    Some(json!(names))
}
