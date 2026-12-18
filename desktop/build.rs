fn main() {
    println!("cargo:rerun-if-changed=web");
    println!("cargo:rerun-if-changed=icons/icon.ico");
    let manifest = tauri_build::AppManifest::new().commands(&[
        "inventory",
        "choose",
        "drives",
        "start",
        "control",
        "tree",
        "duplicates",
        "initial",
        "reveal",
        "ready",
        "to_tray",
    ]);
    tauri_build::try_build(tauri_build::Attributes::new().app_manifest(manifest))
        .expect("Tauri build");
}
