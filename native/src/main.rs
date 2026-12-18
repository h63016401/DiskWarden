mod cache;
use diskwarden_native::dispatch;
use serde_json::Value;
use std::io::{self, BufRead, Write};

use diskwarden_native::analysis::{self, Control};
use std::sync::Arc;

fn stream() -> io::Result<()> {
    let mut line = String::new();
    io::stdin().read_line(&mut line)?;
    let req: Value = serde_json::from_str(&line)?;
    if req["v"] != 2 || req["op"] != "walk" {
        return Ok(());
    }
    let control = Arc::new(Control::default());
    let reader = control.clone();
    std::thread::spawn(move || {
        for cmd in io::stdin().lock().lines().map_while(Result::ok) {
            match cmd.as_str() {
                "pause" => reader.pause(true),
                "resume" => reader.pause(false),
                _ => break,
            }
        }
        reader.cancel();
    });
    let mut out = io::BufWriter::with_capacity(128 * 1024, io::stdout().lock());
    writeln!(out, "ready:2")?;
    out.flush()?;
    let result = analysis::analyze(
        req["path"].as_str().unwrap_or_default(),
        req["top"].as_u64().unwrap_or(200) as usize,
        &control,
        &mut |v| {
            if writeln!(out, "{v}").and_then(|_| out.flush()).is_err() {
                control.cancel();
            }
        },
    );
    match result {
        Ok(data) => {
            writeln!(out, "result")?;
            // Stream straight to the pipe. Never construct a single JSON
            // string or an unbounded output queue in the Rust process.
            serde_json::to_writer(&mut out, &data)?;
        }
        Err(e) => writeln!(out, "error:{e}")?,
    }
    out.flush()
}
fn main() {
    analysis::configure_pool();
    if std::env::args().nth(1).as_deref() == Some("--walk") {
        std::thread::Builder::new()
            .stack_size(16 * 1024 * 1024)
            .spawn(stream)
            .unwrap()
            .join()
            .unwrap()
            .unwrap();
        return;
    }
    let mut out = io::BufWriter::new(io::stdout().lock());
    let cleaning = std::env::args().nth(1).as_deref() == Some("--reviewed-cache");
    for line in io::stdin().lock().lines().map_while(Result::ok) {
        let response = serde_json::from_str::<Value>(&line).ok().and_then(|input| {
            if cleaning {
                cache::batch(input)
            } else {
                dispatch(&input)
            }
        });
        if serde_json::to_writer(&mut out, &response).is_err()
            || out.write_all(b"\n").and_then(|_| out.flush()).is_err()
        {
            break;
        }
    }
}
