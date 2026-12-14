use serde_json::{json, Value};
use std::collections::{HashMap, HashSet};

pub fn project(name: &str, cargo: bool, pom: bool) -> Option<&'static str> {
    Some(match name {
        "node_modules" => "node",
        ".venv" | "venv" | "__pycache__" | ".pytest_cache" | ".mypy_cache" | ".tox"
        | ".ruff_cache" => "python",
        ".next" | ".nuxt" | ".turbo" | ".parcel-cache" | ".angular" | "bower_components" => "web",
        ".gradle" => "jvm",
        ".terraform" => "infra",
        "target" if cargo => "rust",
        "target" if pom => "jvm",
        _ => return None,
    })
}

// Version references contain only measured file IDs and sizes, not manifest paths.
pub fn weights(req: &Value) -> Option<Value> {
    let mut physical = HashMap::<&str, (u64, usize)>::new();
    let mut versions = Vec::new();
    for row in req["versions"].as_array()? {
        let mut ids = HashSet::new();
        for file in row.as_array()? {
            let id = file[0].as_str()?;
            let size = file[1].as_u64()?;
            let entry = physical.entry(id).or_insert((size, 0));
            if size != entry.0 {
                return None;
            }
            if ids.insert(id) {
                entry.1 += 1;
            }
        }
        versions.push(ids);
    }
    let mut rows = Vec::new();
    for ids in versions {
        let (mut total, mut common) = (0u64, 0u64);
        for id in ids {
            let (size, count) = physical[id];
            total = total.checked_add(size)?;
            if count > 1 {
                common = common.checked_add(size)?;
            }
        }
        rows.push([total, common]);
    }
    let shared = physical
        .values()
        .filter(|v| v.1 > 1)
        .try_fold(0u64, |a, v| a.checked_add(v.0))?;
    Some(json!({"rows":rows,"shared":shared}))
}

fn bytes(s: &str) -> Option<u64> {
    let (text, unit) = s.trim().split_once('B')?;
    if !unit.is_empty() {
        let percent = unit
            .trim()
            .strip_prefix('(')?
            .strip_suffix("%)")?
            .parse::<f64>()
            .ok()?;
        if !(0.0..=100.0).contains(&percent) {
            return None;
        }
    }
    let (magnitude, base) = text
        .strip_suffix('i')
        .map_or((text, 1000f64), |v| (v, 1024f64));
    let (number, power) = match magnitude.chars().last()? {
        '0'..='9' => (magnitude, 0),
        ch => (
            &magnitude[..magnitude.len() - ch.len_utf8()],
            "KMGTP".find(ch)? as i32 + 1,
        ),
    };
    let value = (number.trim().parse::<f64>().ok()? * base.powi(power)).round();
    (0.0..=9_007_199_254_740_991.0)
        .contains(&value)
        .then_some(value as u64)
}

pub fn docker(req: &Value) -> Option<Value> {
    let mut results = Vec::new();
    for row in req["rows"].as_array()? {
        let size = bytes(row[0].as_str()?)?;
        let reclaim = bytes(row[1].as_str()?)?.min(size);
        results.push([size, reclaim]);
    }
    Some(json!(results))
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn shared_files_are_counted_once() {
        let sample = json!({"versions":[[["a",7],["a",7],["b",2]],[["a",7]]]});
        assert_eq!(
            weights(&sample),
            Some(json!({"rows":[[9,7],[7,7]],"shared":7}))
        );
    }
    #[test]
    fn manifest_required() {
        assert_eq!(project("target", false, false), None);
        assert_eq!(project("target", true, false), Some("rust"));
    }
    #[test]
    fn units_and_caps() {
        assert_eq!(
            docker(&json!({"rows":[["2GB","1GiB (54%)"],["512B","1MB"]]})),
            Some(json!([[2000000000u64, 1073741824], [512, 512]]))
        );
        assert!(bytes("-1GB").is_none());
    }
}
