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

/// The paid option's Google client (`docs/PAID.md`). Official builds get its
/// ID and secret from the release environment's secrets; every other build
/// (CI, a copy built from the public code) has none and offers only the free
/// route. The values are written to `OUT_DIR` scrambled with a key made for
/// this build, never as plain strings.
fn paid_client() {
    let id_var = "PAID_GOOGLE_CLIENT_ID";
    let secret_var = "PAID_GOOGLE_CLIENT_SECRET";
    println!("cargo:rerun-if-env-changed={id_var}");
    println!("cargo:rerun-if-env-changed={secret_var}");
    let read = |var: &str| {
        std::env::var(var)
            .ok()
            .map(|v| v.trim().to_owned())
            .filter(|v| !v.is_empty())
    };
    let out = Path::new(&std::env::var("OUT_DIR").expect("OUT_DIR")).join("paid_client.rs");
    let code = match (read(id_var), read(secret_var)) {
        (None, None) => "pub(crate) const PAID: Option<Scrambled> = None;\n".to_owned(),
        (Some(id), Some(secret)) => {
            let parts = [random_u64(1), random_u64(2)];
            let seed = scramble::seed(parts);
            let id = scramble::apply(id.as_bytes(), seed, scramble::ID_SALT);
            let secret = scramble::apply(secret.as_bytes(), seed, scramble::SECRET_SALT);
            format!(
                "pub(crate) const PAID: Option<Scrambled> = Some(Scrambled {{\n    \
                 seed: [{}, {}],\n    id: &{:?},\n    secret: &{:?},\n}});\n",
                parts[0], parts[1], id, secret
            )
        }
        _ => panic!("set both {id_var} and {secret_var}, or neither"),
    };
    std::fs::write(&out, code).expect("write paid_client.rs");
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
