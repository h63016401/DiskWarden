//! Read-only installed-program inventory. Enumerate only the Windows
//! uninstall keys. Never invoke MSI, run a command, or mutate registration.
use serde::Serialize;
use std::ptr::{null, null_mut};
use windows_sys::Win32::{
    Foundation::{ERROR_FILE_NOT_FOUND, ERROR_NO_MORE_ITEMS, ERROR_SUCCESS},
    System::Registry::*,
};

const UNINSTALL: &str = r"Software\Microsoft\Windows\CurrentVersion\Uninstall";
type Result<T> = std::result::Result<T, &'static str>;
fn wide(text: &str) -> Vec<u16> {
    text.encode_utf16().chain([0]).collect()
}

struct Key(HKEY);
impl Drop for Key {
    fn drop(&mut self) {
        unsafe {
            RegCloseKey(self.0);
        }
    }
}
impl Key {
    fn open(parent: HKEY, name: &str, flags: u32) -> Result<Option<Self>> {
        let mut key = null_mut();
        let code =
            unsafe { RegOpenKeyExW(parent, wide(name).as_ptr(), 0, KEY_READ | flags, &mut key) };
        match code {
            ERROR_SUCCESS => Ok(Some(Self(key))),
            ERROR_FILE_NOT_FOUND => Ok(None),
            _ => Err("registry unavailable"),
        }
    }
    fn subkey(&self, index: u32) -> Result<Option<String>> {
        let mut buf = [0u16; 256];
        let mut n = buf.len() as u32;
        let status = unsafe {
            RegEnumKeyExW(
                self.0,
                index,
                buf.as_mut_ptr(),
                &mut n,
                null(),
                null_mut(),
                null_mut(),
                null_mut(),
            )
        };
        match status {
            ERROR_NO_MORE_ITEMS => Ok(None),
            ERROR_SUCCESS => String::from_utf16(&buf[..n as usize])
                .map(Some)
                .map_err(|_| "invalid name"),
            _ => Err("incomplete inventory"),
        }
    }
    fn read(&self, name: &str) -> Result<String> {
        let name = wide(name);
        let (mut n, mut kind) = (0u32, 0u32);
        let code = unsafe {
            RegGetValueW(
                self.0,
                null(),
                name.as_ptr(),
                RRF_RT_ANY,
                &mut kind,
                null_mut(),
                &mut n,
            )
        };
        if code == ERROR_FILE_NOT_FOUND {
            return Ok(String::new());
        }
        if code != ERROR_SUCCESS || n > 131072 {
            return Err("unreadable value");
        }
        let mut buf = vec![0u16; n.div_ceil(2) as usize + 1];
        n = (buf.len() * 2) as u32;
        let code = unsafe {
            RegGetValueW(
                self.0,
                null(),
                name.as_ptr(),
                RRF_RT_ANY,
                &mut kind,
                buf.as_mut_ptr().cast(),
                &mut n,
            )
        };
        if code != ERROR_SUCCESS {
            return Err("changed value");
        }
        match kind {
            REG_SZ | REG_EXPAND_SZ if n % 2 == 0 => {
                let text =
                    String::from_utf16(&buf[..(n / 2) as usize]).map_err(|_| "invalid text")?;
                let trimmed = text.trim_end_matches('\0');
                if trimmed.contains('\0') {
                    return Err("invalid value");
                }
                Ok(trimmed.into())
            }
            REG_DWORD if n == 4 => Ok((buf[0] as u32 | ((buf[1] as u32) << 16)).to_string()),
            REG_QWORD if n == 8 => Ok(buf[..4]
                .iter()
                .rev()
                .fold(0u64, |v, &word| (v << 16) | u64::from(word))
                .to_string()),
            _ => Err("unsupported registry format"),
        }
    }
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Program {
    pub scope: &'static str,
    pub key: String,
    pub name: String,
    pub publisher: String,
    pub version: String,
    pub size: u64,
    pub location: String,
    pub command: String,
    pub icon: String,
    pub msi: bool,
    pub has_children: bool,
    pub hidden: bool,
}

fn packed_guid(id: &str) -> Option<String> {
    if !id.starts_with('{') || !id.ends_with('}') || id.len() != 38 {
        return None;
    }
    let digits: Vec<_> = id.chars().filter(|c| c.is_ascii_hexdigit()).collect();
    if digits.len() != 32 {
        return None;
    }
    let order = [
        7, 6, 5, 4, 3, 2, 1, 0, 11, 10, 9, 8, 15, 14, 13, 12, 17, 16, 19, 18, 21, 20, 23, 22, 25,
        24, 27, 26, 29, 28, 31, 30,
    ];
    Some(order.iter().map(|&i| digits[i]).collect())
}
fn product_icon(id: &str) -> String {
    if let Some(code) = packed_guid(id) {
        for (parent, base) in [
            (HKEY_CURRENT_USER, r"Software\Microsoft\Installer"),
            (HKEY_CLASSES_ROOT, "Installer"),
        ] {
            if let Ok(Some(k)) =
                Key::open(parent, &format!(r"{base}\Products\{code}"), KEY_WOW64_64KEY)
            {
                if let Ok(icon) = k.read("ProductIcon") {
                    if !icon.is_empty() {
                        return icon;
                    }
                }
            }
        }
    }
    String::new()
}
fn flag(k: &Key, name: &str) -> Result<bool> {
    let text = k.read(name)?;
    match text.trim() {
        "" | "0" => Ok(false),
        "1" => Ok(true),
        _ => Err("unknown registry flag"),
    }
}
fn entry(k: &Key, scope: &'static str, key: String) -> Result<Program> {
    let msi = flag(k, "WindowsInstaller")?;
    let mut icon = k.read("DisplayIcon")?;
    if msi && icon.is_empty() {
        icon = product_icon(&key);
    }
    let release = k.read("ReleaseType")?.to_ascii_lowercase();
    let hidden = flag(k, "SystemComponent")?
        || flag(k, "NoRemove")?
        || !k.read("ParentKeyName")?.is_empty()
        || ["update", "hotfix", "security", "service pack"]
            .iter()
            .any(|term| release.contains(term));
    let kb = k.read("EstimatedSize")?;
    let size = if kb.is_empty() {
        0
    } else {
        kb.trim().parse::<u32>().map_err(|_| "unknown size")? as u64 * 1024
    };
    Ok(Program {
        scope,
        key,
        hidden,
        msi,
        icon,
        size,
        has_children: k.subkey(0)?.is_some(),
        name: k.read("DisplayName")?,
        publisher: k.read("Publisher")?,
        version: k.read("DisplayVersion")?,
        location: k.read("InstallLocation")?,
        command: k.read("UninstallString")?,
    })
}

pub fn programs() -> Result<Vec<Program>> {
    let mut rows = vec![];
    for (scope, base, view) in [
        ("user", HKEY_CURRENT_USER, KEY_WOW64_64KEY),
        ("machine", HKEY_LOCAL_MACHINE, KEY_WOW64_64KEY),
        ("machine32", HKEY_LOCAL_MACHINE, KEY_WOW64_32KEY),
    ] {
        let Some(root) = Key::open(base, UNINSTALL, view)? else {
            continue;
        };
        let mut i = 0;
        while let Some(name) = root.subkey(i)? {
            if rows.len() >= 50000 {
                return Err("inventory limit");
            }
            let k = Key::open(root.0, &name, view)?.ok_or("inventory changed")?;
            rows.push(entry(&k, scope, name)?);
            i += 1;
        }
    }
    Ok(rows)
}
#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn msi_icon_key() {
        assert_eq!(
            packed_guid("{12345678-ABCD-1234-5678-123456789ABC}").as_deref(),
            Some("87654321DCBA4321658721436587A9CB")
        );
        assert_eq!(packed_guid("unknown"), None);
    }
}
