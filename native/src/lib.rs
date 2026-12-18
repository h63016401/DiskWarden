use serde_json::{json, Value};
pub mod analysis;
pub mod apps;
pub mod cache_catalog;
pub mod developer;
pub mod inventory;
pub mod review;
pub mod scan;
pub mod watch;

pub fn dispatch(req: &Value) -> Option<Value> {
    if req["v"] != 1 {
        return None;
    }
    match req["op"].as_str()? {
        "directory" => scan::directory(req),
        "weights" => developer::weights(req),
        "docker" => developer::docker(req),
        "inventory" => Some(match inventory::programs() {
            Ok(items) => json!({"items":items}),
            Err(reason) => json!({"error":reason}),
        }),
        "processes" => apps::processes(),
        "leftovers" => apps::leftovers(req),
        "sample" => watch::sample(req),
        "review" => review::check(req),
        "metadata" => scan::metadata(req),
        "attributes" => scan::attributes(req),
        "capabilities" => Some(json!({"protocol":1,"batchAttributes":true,"metadata":true})),
        "hash" => scan::hash(req),
        "hello" => Some(json!(env!("CARGO_PKG_VERSION"))),
        _ => None,
    }
}

#[cfg(test)]
pub mod tests {
    use super::*;
    #[test]
    fn refuse_unknown_commands_and_protocols() {
        assert!(dispatch(&json!({"op":"remove","v":1})).is_none());
        assert!(dispatch(&json!({"op":"hello","v":2})).is_none());
        assert!(dispatch(&json!({"op":"hash","v":1,"path":"relative"})).is_none());
    }
}
