//! Reads the app's brand from `brand.json` at the top of the repository and
//! hands it to the code as `BRAND_*` variables (see `src/brand.rs`), so the
//! name is written in one place. The version comes the same way, from
//! `package.json` (`APP_VERSION`), which is where releases bump it.

use std::path::Path;

fn main() {
    let path = Path::new(env!("CARGO_MANIFEST_DIR")).join("../../brand.json");
    println!("cargo:rerun-if-changed={}", path.display());
    let text = std::fs::read_to_string(&path).expect("read brand.json");
    let brand: serde_json::Value = serde_json::from_str(&text).expect("parse brand.json");
    for (key, var) in [
        ("name", "BRAND_NAME"),
        ("shortName", "BRAND_SHORT_NAME"),
        ("id", "BRAND_ID"),
        ("envPrefix", "BRAND_ENV_PREFIX"),
        ("website", "BRAND_WEBSITE"),
    ] {
        let value = brand[key]
            .as_str()
            .unwrap_or_else(|| panic!("brand.json needs \"{key}\""));
        println!("cargo:rustc-env={var}={value}");
    }

    let path = Path::new(env!("CARGO_MANIFEST_DIR")).join("../../package.json");
    println!("cargo:rerun-if-changed={}", path.display());
    let text = std::fs::read_to_string(&path).expect("read package.json");
    let package: serde_json::Value = serde_json::from_str(&text).expect("parse package.json");
    let version = package["version"]
        .as_str()
        .expect("package.json needs \"version\"");
    println!("cargo:rustc-env=APP_VERSION={version}");

    paid_client();
}

/// The paid option's Google client (`docs/PAID.md`). An official build gets
/// it as Google's downloaded client JSON, in a file named by
/// `PAID_GOOGLE_CLIENT_FILE`; every other build (CI, a copy built from the
/// public code) has none and offers only the free route. The ID and secret
/// are written to `OUT_DIR` scrambled with a key made for this build, never
/// as plain strings.
///
/// Only the file's path goes through the environment. Cargo stores the value
/// of every variable a build script watches in its fingerprint, in plain text
/// under `target/`, and tracks a watched file by its time, not its contents.
fn paid_client() {
    let var = "PAID_GOOGLE_CLIENT_FILE";
    println!("cargo:rerun-if-env-changed={var}");
    let out = Path::new(&std::env::var("OUT_DIR").expect("OUT_DIR")).join("paid_client.rs");
    let path = std::env::var(var)
        .ok()
        .map(|v| v.trim().to_owned())
        .filter(|v| !v.is_empty());
    let code = match path {
        None => "pub(crate) const PAID: Option<Scrambled> = None;\n".to_owned(),
        Some(path) => {
            println!("cargo:rerun-if-changed={path}");
            let (id, secret) = read_client_file(Path::new(&path));
            // Cargo records the path in plain text under `target/`, and
            // Google names the file it downloads after the client ID
            // (`client_secret_<ID>.json`).
            let id_part = id.split('.').next().unwrap_or(&id);
            if path.contains(id_part) {
                panic!(
                    "PAID_GOOGLE_CLIENT_FILE: the file's path contains the client ID, \
                     which Cargo would record under target/. Copy the file to a path \
                     without it (docs/DEVELOPMENT.md)."
                );
            }
            let parts = [random_u64(1), random_u64(2)];
            let seed = scramble::seed(parts);
            let id = scramble::apply(id.as_bytes(), seed, scramble::ID_STREAM);
            let secret = scramble::apply(secret.as_bytes(), seed, scramble::SECRET_STREAM);
            format!(
                "pub(crate) const PAID: Option<Scrambled> = Some(Scrambled {{\n    \
                 seed: [{}, {}],\n    id: &{:?},\n    secret: &{:?},\n}});\n",
                parts[0], parts[1], id, secret
            )
        }
    };
    std::fs::write(&out, code).expect("write paid_client.rs");
}

/// The ID and secret from Google's downloaded client JSON. A failure names
/// what's wrong and never prints a value.
fn read_client_file(path: &Path) -> (String, String) {
    let text = std::fs::read_to_string(path)
        .unwrap_or_else(|e| panic!("PAID_GOOGLE_CLIENT_FILE: can't read the file ({e})"));
    let json: serde_json::Value = serde_json::from_str(&text)
        .unwrap_or_else(|_| panic!("PAID_GOOGLE_CLIENT_FILE: not a JSON file"));
    let field = |k: &str| {
        json["installed"][k]
            .as_str()
            .map(|v| v.trim().to_owned())
            .filter(|v| !v.is_empty())
            .unwrap_or_else(|| {
                panic!("PAID_GOOGLE_CLIENT_FILE: no \"installed\".\"{k}\" (a Desktop app client's JSON)")
            })
    };
    (field("client_id"), field("client_secret"))
}

/// A fresh value for each build. The seed only needs to differ between
/// builds, not to be secret from a debugger, so std's randomly keyed hasher
/// is enough and no extra dependency is needed.
fn random_u64(n: u64) -> u64 {
    use std::hash::{BuildHasher, Hasher};
    let mut hasher = std::collections::hash_map::RandomState::new().build_hasher();
    hasher.write_u64(n);
    if let Ok(time) = std::time::SystemTime::now().duration_since(std::time::UNIX_EPOCH) {
        hasher.write_u128(time.as_nanos());
    }
    hasher.finish()
}

#[path = "src/auth/scramble.rs"]
mod scramble;
