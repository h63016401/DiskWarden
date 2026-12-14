use serde_json::{json, Value};
use std::io::{self, BufRead, Write};
mod apps;
mod developer;
mod scan;
mod watch;

fn dispatch(req: &Value) -> Option<Value> {
    if req["v"] != 1 {
        return None;
    }
    match req["op"].as_str()? {
        "directory" => scan::directory(req),
        "weights" => developer::weights(req),
        "docker" => developer::docker(req),
        "processes" => apps::processes(),
        "leftovers" => apps::leftovers(req),
        "sample" => watch::sample(req),
        "hash" => scan::hash(req),
        "hello" => Some(json!(env!("CARGO_PKG_VERSION"))),
        _ => None,
    }
}

fn main() {
    let mut out = io::BufWriter::new(io::stdout().lock());
    for line in io::stdin().lock().lines().map_while(Result::ok) {
        let response = serde_json::from_str::<Value>(&line)
            .ok()
            .and_then(|input| dispatch(&input));
        if serde_json::to_writer(&mut out, &response).is_err()
            || out.write_all(b"\n").and_then(|_| out.flush()).is_err()
        {
            break;
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn refuse_unknown_commands_and_protocols() {
        assert!(dispatch(&json!({"op":"remove","v":1})).is_none());
        assert!(dispatch(&json!({"op":"hello","v":2})).is_none());
        assert!(dispatch(&json!({"op":"hash","v":1,"path":"relative"})).is_none());
    }
}
