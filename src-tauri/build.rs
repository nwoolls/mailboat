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
/// A debug build keeps the helper it finds when all three files are newer
/// than the Swift source. Tauri watches the helper, so rewriting it made the
/// next Cargo command rebuild the app and every test that links it, even
/// with nothing changed. A release build always makes it fresh, so the one
/// it ships is stripped and comes from the source being built.
fn build_ai_helper() {
    let target = std::env::var("TARGET").unwrap_or_default();
    if !target.ends_with("apple-darwin") {
        return;
    }
    let source = std::path::Path::new("macos/ai-helper.swift");
    println!("cargo:rerun-if-changed={}", source.display());
    let out_dir = std::path::Path::new("binaries");
    std::fs::create_dir_all(out_dir).expect("create src-tauri/binaries");
    let release = std::env::var("PROFILE").as_deref() == Ok("release");
    let slices = [
        ("aarch64-apple-darwin", "arm64"),
        ("x86_64-apple-darwin", "x86_64"),
    ];
    let outputs: Vec<_> = slices
        .iter()
        .map(|(triple, _)| format!("ai-helper-{triple}"))
        .chain(["ai-helper-universal-apple-darwin".to_owned()])
        .map(|name| out_dir.join(name))
        .collect();
    if !release && newer_than(&outputs, source) {
        return;
    }
    let mut made = Vec::new();
    for (triple, arch) in slices {
        let out = out_dir.join(format!("ai-helper-{triple}"));
        let temp = temp_path(&out);
        let status = std::process::Command::new("xcrun")
            .args(["swiftc", "-parse-as-library", "-O", "-target"])
            // Foundation Models arrived in macOS 26; on older systems the
            // helper won't start and the app shows Apple Intelligence as
            // unavailable. On an Intel Mac with macOS 26 it starts and
            // reports the Mac as not eligible, and the app hides it.
            .arg(format!("{arch}-apple-macos26.0"))
            .arg("macos/ai-helper.swift")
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
    let universal = out_dir.join("ai-helper-universal-apple-darwin");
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
    for (temp, out) in made {
        std::fs::rename(&temp, &out).expect("move the Apple Intelligence helper into place");
    }
}

/// Whether every file in `outputs` exists and was written after `source`
/// last changed. Anything it can't read counts as out of date.
fn newer_than(outputs: &[std::path::PathBuf], source: &std::path::Path) -> bool {
    let modified = |path: &std::path::Path| std::fs::metadata(path).and_then(|m| m.modified());
    let Ok(source_time) = modified(source) else {
        return false;
    };
    outputs
        .iter()
        .all(|out| modified(out).is_ok_and(|time| time > source_time))
}

/// A file beside `path` to write first and rename over it, so no build
/// running at the same time reads or bundles a half-written helper.
fn temp_path(path: &std::path::Path) -> std::path::PathBuf {
    let mut name = path.file_name().unwrap_or_default().to_os_string();
    name.push(format!(".{}.tmp", std::process::id()));
    path.with_file_name(name)
}
