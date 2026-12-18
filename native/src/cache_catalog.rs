//! The preview receives sizes only. The actual writer is in the helper binary.
use crate::{scan, watch};
use serde_json::{json, Value};
use std::path::Path;

pub const TARGETS: [&str; 9] = [
    "browser.chrome",
    "browser.edge",
    "win.shadercache",
    "dev.npm",
    "dev.yarn",
    "dev.pip",
    "dev.uv",
    "dev.nuget.http",
    "dev.go.build",
];
pub fn roots(target: &str) -> Option<&'static [&'static str]> {
    Some(match target {
        "browser.chrome" => &[r"Google\Chrome\User Data\Default\Cache"],
        "browser.edge" => &[r"Microsoft\Edge\User Data\Default\Cache"],
        "win.shadercache" => &[
            r"NVIDIA\DXCache",
            r"NVIDIA\GLCache",
            "D3DSCache",
            r"AMD\DxCache",
            r"AMD\GLCache",
        ],
        "dev.npm" => &["npm-cache"],
        "dev.yarn" => &[r"Yarn\Cache"],
        "dev.pip" => &[r"pip\cache"],
        "dev.uv" => &[r"uv\cache"],
        "dev.nuget.http" => &[r"NuGet\v3-cache"],
        "dev.go.build" => &["go-build"],
        _ => return None,
    })
}

pub fn usage(base: &Path) -> Option<Value> {
    scan::local(base.to_str()?)?;
    let mut members = vec![];
    let mut paths = vec![];
    for id in TARGETS {
        for name in roots(id)? {
            let path = base.join(name);
            if path.try_exists().unwrap_or(true) {
                members.push(id);
                paths.push(path);
            }
        }
    }
    let result = watch::sample(&json!({"roots":paths,"split":false,"limit":60000}))?;
    let measurements = result.as_array()?;
    if measurements.len() != members.len() {
        return None;
    }
    let mut rows = Vec::new();
    for id in TARGETS {
        let (mut size, mut files, mut partial) = (0u64, 0u64, false);
        for (i, name) in members.iter().enumerate() {
            if id != *name {
                continue;
            }
            let row = &measurements[i];
            size = size.checked_add(row["size"].as_u64()?)?;
            files = files.checked_add(row["files"].as_u64()?)?;
            partial |= row["partial"].as_bool()?;
        }
        if files > 0 || partial {
            rows.push(json!({"id":id,"bytes":size,"files":files,"partial":partial}));
        }
    }
    rows.sort_by_key(|r| std::cmp::Reverse(r["bytes"].as_u64()));
    Some(json!(rows))
}
