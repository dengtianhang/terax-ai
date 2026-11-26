fn main() {
    configure_sidecar();
    tauri_build::build()
}

fn configure_sidecar() {
    let Ok(target) = std::env::var("TARGET") else {
        return;
    };
    let extension = if target.contains("windows") {
        ".exe"
    } else {
        ""
    };
    let mut present = Vec::new();
    for sidecar in ["terax-cli", "terax-mermaid-renderer"] {
        let path = format!("binaries/{sidecar}-{target}{extension}");
        let valid =
            std::fs::metadata(&path).is_ok_and(|metadata| metadata.is_file() && metadata.len() > 0);
        if valid {
            present.push(format!("binaries/{sidecar}"));
        } else if std::env::var("PROFILE").as_deref() == Ok("release") {
            panic!("release sidecar {path} is missing or empty; run the Tauri build hooks");
        }
    }
    if present.len() == 2 {
        return;
    }

    let mut config = std::env::var("TAURI_CONFIG")
        .map(|value| serde_json::from_str(&value).expect("parse TAURI_CONFIG"))
        .unwrap_or_else(|_| serde_json::json!({}));
    config["bundle"]["externalBin"] = serde_json::json!(present);
    std::env::set_var(
        "TAURI_CONFIG",
        serde_json::to_string(&config).expect("serialize TAURI_CONFIG"),
    );
}
