fn main() {
    // `generate_context!()` embeds the icons at compile time, but Cargo
    // doesn't know that, so a regenerated icon set kept the old Dock icon.
    println!("cargo:rerun-if-changed=icons");
    // `tauri.conf.json` points at `package.json` for the version, and the
    // resolved version is baked in when this script runs. Cargo only knows
    // the config file, so a release's version bump needs this line.
    println!("cargo:rerun-if-changed=../package.json");
    build_ai_helper();
    tauri_build::build()
}

/// Compiles the Apple Intelligence helper (`macos/ai-helper.swift`) to
/// `binaries/ai-helper-<target>`, where Tauri picks it up as a sidecar
/// (`tauri.macos.conf.json`) and copies it next to the app's binary.
/// Needs Xcode's Swift compiler, as the app icons do. Stripped of its
/// symbols in release builds, like the app's own binary.
///
/// Every Mac build makes the helper for both architectures and joins them
/// into `ai-helper-universal-apple-darwin`, which a universal build
/// (`--target universal-apple-darwin`, the release) bundles. Tauri builds
/// such an app one architecture at a time, and this script can't tell it
/// apart from a plain build, so it always makes all three; the second
/// architecture costs a few seconds, and only when the helper changes.
/// The universal helper is joined from this run's own slices, and all
/// three are moved into place only once they're made, so a debug build
/// running beside a release build can't mix its slice into the release's.
///
/// A debug build keeps the helpers it finds when all three exist and
/// `binaries/ai-helper.stamp` holds the fingerprint of the Swift source and
/// the compiler flags they were made from. Tauri watches the helper, so
/// rewriting it made the next Cargo command rebuild the app and every test
/// that links it, even with nothing changed. The old stamp is removed before
/// any helper is replaced and the new one written only after all three are
/// in place, and both architectures are compiled from one copy of the
/// source, so a stamp always matches the helpers beside it. Cargo watches
/// all three, so deleting one runs this again. A release build always makes
/// them fresh, so the helper it ships is stripped and comes from the source
/// being built. Nothing serializes builds that run at the same time in one
/// checkout (a debug build could replace a release's helper before Tauri
/// copies it); releases are built on CI runners, where nothing runs beside
/// them.
fn build_ai_helper() {
    let target = std::env::var("TARGET").unwrap_or_default();
    if !target.ends_with("apple-darwin") {
        return;
    }
    let source_path = std::path::Path::new("macos/ai-helper.swift");
    println!("cargo:rerun-if-changed={}", source_path.display());
    let out_dir = std::path::Path::new("binaries");
    std::fs::create_dir_all(out_dir).expect("create src-tauri/binaries");
    let release = std::env::var("PROFILE").as_deref() == Ok("release");
    let slices = [
        ("aarch64-apple-darwin", "arm64"),
        ("x86_64-apple-darwin", "x86_64"),
    ];
    let universal = out_dir.join("ai-helper-universal-apple-darwin");
    let outputs: Vec<_> = slices
        .iter()
        .map(|(triple, _)| out_dir.join(format!("ai-helper-{triple}")))
        .chain([universal.clone()])
        .collect();
    for out in &outputs {
        println!("cargo:rerun-if-changed={}", out.display());
    }
    let source = std::fs::read(source_path).expect("read macos/ai-helper.swift");
    let stamp_path = out_dir.join("ai-helper.stamp");
    let stamp = fingerprint(&source);
    if !release
        && outputs.iter().all(|out| out.is_file())
        && std::fs::read_to_string(&stamp_path).is_ok_and(|old| old == stamp)
    {
        return;
    }
    // The copy both architectures are compiled from, so an edit made while
    // this runs can't give them different sources.
    let snapshot_dir =
        std::path::PathBuf::from(std::env::var("OUT_DIR").expect("Cargo sets OUT_DIR"))
            .join("ai-helper");
    std::fs::create_dir_all(&snapshot_dir).expect("create the helper's source folder");
    let snapshot = snapshot_dir.join("ai-helper.swift");
    std::fs::write(&snapshot, &source).expect("copy macos/ai-helper.swift");
    let mut made = Vec::new();
    for (triple, arch) in slices {
        let out = out_dir.join(format!("ai-helper-{triple}"));
        let temp = temp_path(&out);
        let status = std::process::Command::new("xcrun")
            .arg("swiftc")
            .args(SWIFTC_FLAGS)
            .arg("-target")
            .arg(format!("{arch}-{SWIFT_TARGET_OS}"))
            .arg(&snapshot)
            .arg("-o")
            .arg(&temp)
            .status()
            .expect("run xcrun swiftc (install Xcode) to build the Apple Intelligence helper");
        assert!(
            status.success(),
            "building macos/ai-helper.swift for {arch} failed"
        );
        // Swift isn't built by Cargo, so the release profile's `strip = true`
        // doesn't reach the helper: strip it here as well, so no shipped
        // binary names its functions (DASA 1.8.2). Debug builds keep them.
        if release {
            let status = std::process::Command::new("xcrun")
                .arg("strip")
                .arg(&temp)
                .status()
                .expect("run xcrun strip on the Apple Intelligence helper");
            assert!(
                status.success(),
                "stripping the Apple Intelligence helper failed"
            );
        }
        made.push((temp, out));
    }
    let temp = temp_path(&universal);
    let status = std::process::Command::new("xcrun")
        .arg("lipo")
        .arg("-create")
        .args(made.iter().map(|(slice, _)| slice))
        .arg("-output")
        .arg(&temp)
        .status()
        .expect("run xcrun lipo to join the Apple Intelligence helper's architectures");
    assert!(
        status.success(),
        "joining the Apple Intelligence helper's architectures failed"
    );
    made.push((temp, universal));
    // The old stamp goes first, so a build that stops between here and the
    // new stamp leaves none, and the next run makes the helpers again.
    match std::fs::remove_file(&stamp_path) {
        Ok(()) => {}
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => {}
        Err(e) => panic!("remove the Apple Intelligence helper's stamp: {e}"),
    }
    for (temp, out) in made {
        std::fs::rename(&temp, &out).expect("move the Apple Intelligence helper into place");
    }
    let temp = temp_path(&stamp_path);
    std::fs::write(&temp, &stamp).expect("write the Apple Intelligence helper's stamp");
    std::fs::rename(&temp, &stamp_path).expect("move the Apple Intelligence helper's stamp");
}

/// The flags the helper is compiled with, besides its target.
const SWIFTC_FLAGS: [&str; 2] = ["-parse-as-library", "-O"];

/// The system part of the helper's target. Foundation Models arrived in
/// macOS 26; on older systems the helper won't start and the app shows
/// Apple Intelligence as unavailable. On an Intel Mac with macOS 26 it
/// starts and reports the Mac as not eligible, and the app hides it.
const SWIFT_TARGET_OS: &str = "apple-macos26.0";

/// What the helpers are made from: the Swift source and the flags. Only
/// compared with the stamp an earlier build of this checkout wrote, so a
/// hash that changes between Rust versions only costs one rebuild.
fn fingerprint(source: &[u8]) -> String {
    use std::hash::{Hash, Hasher};
    let mut hasher = std::collections::hash_map::DefaultHasher::new();
    source.hash(&mut hasher);
    SWIFTC_FLAGS.hash(&mut hasher);
    SWIFT_TARGET_OS.hash(&mut hasher);
    format!("{:016x}\n", hasher.finish())
}

/// A file beside `path` to write first and rename over it, so no build
/// running at the same time reads or bundles a half-written helper.
fn temp_path(path: &std::path::Path) -> std::path::PathBuf {
    let mut name = path.file_name().unwrap_or_default().to_os_string();
    name.push(format!(".{}.tmp", std::process::id()));
    path.with_file_name(name)
}
