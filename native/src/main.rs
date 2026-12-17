use diskwarden_native::dispatch;
use serde_json::Value;
use std::io::{self, BufRead, Write};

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
