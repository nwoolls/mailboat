//! The copies of Claude Code and Codex inside the Claude and ChatGPT
//! desktop apps. Neither app puts its copy where other programs look, so
//! someone with only the app (no command-line install) would otherwise be
//! told to install a tool they in effect already have. The app installs
//! nothing itself (owner, 2026-10-25): it uses what's there.
//!
//! These places aren't documented and move with app updates, so they're
//! searched by pattern, newest version first. Found on the owner's Mac and
//! Windows VM (2026-10-25):
//!
//! - Claude app: `<data>/Claude/claude-code/<version>/<id>/` then
//!   `claude.app/Contents/MacOS/claude` (Mac) or `claude.exe` (Windows),
//!   where `<data>` is `~/Library/Application Support` (Mac), `%APPDATA%`,
//!   or, for the Microsoft Store-style install,
//!   `%LOCALAPPDATA%\Packages\Claude_*\LocalCache\Roaming`.
//! - ChatGPT app (Mac): `ChatGPT.app/Contents/Resources/codex-cli/
//!   CodexCLI.app/Contents/MacOS/codex`; the Codex app (MonoCode's
//!   fallback): `Codex.app/Contents/Resources/codex`.
//! - Windows: `app\resources\codex.exe` in the folder Windows keeps the
//!   ChatGPT app's package in (seen 2026-12-26), then where earlier versions
//!   put it: `%LOCALAPPDATA%\OpenAI\Codex\bin\<id>\codex.exe` and
//!   `%LOCALAPPDATA%\Programs\OpenAI\Codex\bin\codex.exe`. An update of the
//!   app leaves those behind, so they come second.
//!
//! A command-line install wins when there's one (`Programs::find`): it's
//! the one the owner keeps up to date, and the apps' copies can be
//! pre-releases pinned to the app.

use std::path::{Path, PathBuf};

/// The Claude app's Claude Code, newest version, if the app is installed.
pub fn claude() -> Option<PathBuf> {
    let binary: &[&str] = if cfg!(windows) {
        &["claude.exe"]
    } else if cfg!(target_os = "linux") {
        &["claude"]
    } else {
        &["claude.app", "Contents", "MacOS", "claude"]
    };
    claude_data_dirs()
        .into_iter()
        .filter_map(|data| newest(&data.join("Claude").join("claude-code"), binary))
        .max_by(|a, b| compare_versions(&a.0, &b.0))
        .map(|(_, path)| path)
}

/// The ChatGPT (or Codex) app's Codex, if one is installed.
pub fn codex() -> Option<PathBuf> {
    codex_candidates().into_iter().find(|p| p.is_file())
}

/// Where the ChatGPT (or Codex) app keeps its copy of Codex, on this
/// system. On Linux the ChatGPT app's `.deb` and `.rpm` put it in
/// `/usr/lib/chatgpt/resources` (seen in both, 2026-11-25).
fn codex_candidates() -> Vec<PathBuf> {
    let mut candidates: Vec<PathBuf> = Vec::new();
    if cfg!(windows) {
        #[cfg(windows)]
        candidates.extend(windows_candidates(
            package_folders(CHATGPT_PACKAGE),
            env_dir("LOCALAPPDATA"),
        ));
    } else if cfg!(target_os = "linux") {
        // Linux has its own list, so a Mac app bundle in a home folder
        // (a restored Mac backup, say) is never tried there.
        candidates.push(PathBuf::from("/usr/lib/chatgpt/resources/codex"));
    } else {
        let mut apps = vec![PathBuf::from("/Applications")];
        if let Some(home) = env_dir("HOME") {
            apps.push(home.join("Applications"));
        }
        for dir in apps {
            candidates.push(dir.join(
                "ChatGPT.app/Contents/Resources/codex-cli/CodexCLI.app/Contents/MacOS/codex",
            ));
            candidates.push(dir.join("Codex.app/Contents/Resources/codex"));
        }
    }
    candidates
}

/// The copies in the ChatGPT app's `packages`, then those that earlier
/// versions of it put in `local`.
#[cfg(windows)]
fn windows_candidates(packages: Vec<PathBuf>, local: Option<PathBuf>) -> Vec<PathBuf> {
    let mut candidates: Vec<PathBuf> = packages
        .into_iter()
        .map(|folder| folder.join(r"app\resources\codex.exe"))
        .filter(|codex| may_run(codex))
        .collect();
    if let Some(local) = local {
        candidates.push(local.join(r"Programs\OpenAI\Codex\bin\codex.exe"));
        // One folder per build, named by an ID: any that has it.
        candidates.extend(subdirs(&local.join(r"OpenAI\Codex\bin")).map(|d| d.join("codex.exe")));
    }
    candidates
}

/// The ChatGPT app's package on Windows: its name and its publisher's ID,
/// which stay the same from version to version.
#[cfg(windows)]
const CHATGPT_PACKAGE: &str = "OpenAI.Codex_2p2nqsd0c76g0";

/// Whether Windows lets this program run the file. It can keep a package's
/// programs to the package itself, and an older copy is then better than one
/// that can't start.
#[cfg(windows)]
fn may_run(program: &Path) -> bool {
    use std::os::windows::fs::OpenOptionsExt;
    use windows_sys::Win32::Storage::FileSystem::{FILE_EXECUTE, FILE_READ_DATA};
    std::fs::OpenOptions::new()
        .access_mode(FILE_READ_DATA | FILE_EXECUTE)
        .open(program)
        .is_ok()
}

/// Where Windows keeps the packages of this family that are installed for
/// this person. Asked of Windows, since the folder that holds them all
/// (`WindowsApps`) can't be listed.
#[cfg(windows)]
fn package_folders(family: &str) -> Vec<PathBuf> {
    use std::os::windows::ffi::OsStringExt;
    use windows_sys::Win32::Foundation::ERROR_SUCCESS;
    use windows_sys::Win32::Storage::Packaging::Appx::{
        GetPackagePathByFullName, GetPackagesByPackageFamily,
    };
    let family: Vec<u16> = family.encode_utf16().chain([0]).collect();
    let (mut count, mut length) = (0u32, 0u32);
    // SAFETY: with no room given, only the sizes needed are written.
    unsafe {
        GetPackagesByPackageFamily(
            family.as_ptr(),
            &mut count,
            std::ptr::null_mut(),
            &mut length,
            std::ptr::null_mut(),
        );
    }
    if count == 0 {
        return Vec::new();
    }
    let mut names = vec![std::ptr::null_mut(); count as usize];
    let mut text = vec![0u16; length as usize];
    // SAFETY: both have the room just asked for, and the sizes say so. The
    // names point into `text`, which outlives them.
    let answer = unsafe {
        GetPackagesByPackageFamily(
            family.as_ptr(),
            &mut count,
            names.as_mut_ptr(),
            &mut length,
            text.as_mut_ptr(),
        )
    };
    if answer != ERROR_SUCCESS {
        return Vec::new();
    }
    names.truncate(count as usize);
    names
        .into_iter()
        .filter_map(|name| {
            let mut length = 0u32;
            // SAFETY: `name` is one of the names above; no room is given, so
            // only the size needed is written.
            unsafe { GetPackagePathByFullName(name, &mut length, std::ptr::null_mut()) };
            let mut path = vec![0u16; length as usize];
            // SAFETY: as above, with the room it asked for.
            let answer = unsafe { GetPackagePathByFullName(name, &mut length, path.as_mut_ptr()) };
            let end = path.iter().position(|&c| c == 0)?;
            (answer == ERROR_SUCCESS && end > 0)
                .then(|| PathBuf::from(std::ffi::OsString::from_wide(&path[..end])))
        })
        .collect()
}

/// Where the Claude app keeps its data, on this system.
fn claude_data_dirs() -> Vec<PathBuf> {
    let mut dirs = Vec::new();
    if cfg!(windows) {
        dirs.extend(env_dir("APPDATA"));
        if let Some(local) = env_dir("LOCALAPPDATA") {
            for package in subdirs(&local.join("Packages")) {
                let is_claude = package
                    .file_name()
                    .and_then(|n| n.to_str())
                    .is_some_and(|n| n.starts_with("Claude_"));
                if is_claude {
                    dirs.push(package.join(r"LocalCache\Roaming"));
                }
            }
        }
    } else if cfg!(target_os = "linux") {
        // The Claude app for Linux keeps its data, Claude Code included,
        // in `~/.config/Claude` (`claude-code/<version>/<build>/claude`,
        // seen from its `.deb`, 2026-11-25), as Electron apps do.
        #[cfg(target_os = "linux")]
        dirs.extend(::dirs::config_dir());
    } else if let Some(home) = env_dir("HOME") {
        dirs.push(home.join("Library/Application Support"));
    }
    dirs
}

/// In `root/<version>/<id>/<binary…>`: the newest version that has the
/// binary, with that version's name.
fn newest(root: &Path, binary: &[&str]) -> Option<(String, PathBuf)> {
    subdirs(root)
        .filter_map(|version| {
            let name = version.file_name()?.to_str()?.to_string();
            let path = subdirs(&version)
                .map(|id| binary.iter().fold(id, |p, part| p.join(part)))
                .find(|p| p.is_file())?;
            Some((name, path))
        })
        .max_by(|a, b| compare_versions(&a.0, &b.0))
}

/// "2.1.308" after "2.1.99": numbers compared as numbers.
fn compare_versions(a: &str, b: &str) -> std::cmp::Ordering {
    let parts = |v: &str| -> Vec<u64> { v.split('.').map(|p| p.parse().unwrap_or(0)).collect() };
    parts(a).cmp(&parts(b))
}

fn subdirs(dir: &Path) -> impl Iterator<Item = PathBuf> {
    std::fs::read_dir(dir)
        .into_iter()
        .flatten()
        .flatten()
        .map(|e| e.path())
        .filter(|p| p.is_dir())
}

fn env_dir(name: &str) -> Option<PathBuf> {
    std::env::var_os(name)
        .filter(|v| !v.is_empty())
        .map(PathBuf::from)
}

#[cfg(test)]
mod tests {
    use super::*;

    /// On Linux the ChatGPT app's own Codex is looked for where its
    /// packages install it; elsewhere that folder isn't asked about.
    #[test]
    fn the_chatgpt_apps_codex_is_looked_for_where_linux_installs_it() {
        let linux = PathBuf::from("/usr/lib/chatgpt/resources/codex");
        let candidates = codex_candidates();
        assert_eq!(candidates.contains(&linux), cfg!(target_os = "linux"));
        // Review (round 13): no Mac app bundle is tried on Linux.
        if cfg!(target_os = "linux") {
            assert_eq!(candidates, [linux]);
        }
    }

    /// Asks the real Windows: a package every Windows has is found, in a
    /// folder that exists, and one that isn't installed is nowhere.
    #[cfg(windows)]
    #[test]
    fn windows_says_where_a_package_is() {
        let settings = package_folders("windows.immersivecontrolpanel_cw5n1h2txyewy");
        assert!(settings.iter().any(|folder| folder.is_dir()));
        assert!(package_folders("Example.Missing_0000000000000").is_empty());
    }

    /// The package's copy comes before one an update left behind, unless
    /// Windows won't let the app open it.
    #[cfg(windows)]
    #[test]
    fn the_packages_codex_comes_first_if_it_may_run() {
        use std::os::windows::fs::OpenOptionsExt;
        let root = tempfile::tempdir().unwrap();
        let (package, local) = (root.path().join("package"), root.path().join("local"));
        let packaged = package.join(r"app\resources\codex.exe");
        let old = local.join(r"OpenAI\Codex\bin\0a1b\codex.exe");
        for program in [&packaged, &old] {
            std::fs::create_dir_all(program.parent().unwrap()).unwrap();
            std::fs::write(program, b"").unwrap();
        }
        let first = || {
            windows_candidates(vec![package.clone()], Some(local.clone()))
                .into_iter()
                .find(|p| p.is_file())
        };
        assert_eq!(first(), Some(packaged.clone()));
        // Held open for this test alone, so Windows refuses anyone else.
        let _held = std::fs::OpenOptions::new()
            .read(true)
            .share_mode(0)
            .open(&packaged)
            .unwrap();
        assert_eq!(first(), Some(old));
    }

    #[test]
    fn versions_compare_as_numbers() {
        use std::cmp::Ordering::*;
        assert_eq!(compare_versions("2.1.308", "2.1.99"), Greater);
        assert_eq!(compare_versions("2.1.295", "2.1.308"), Less);
        assert_eq!(compare_versions("2.1.3", "2.1.3"), Equal);
    }

    #[test]
    fn finds_the_newest_version_that_has_the_binary() {
        let root = std::env::temp_dir().join(format!("ai-apps-test-{}", fastrand::u64(..)));
        let make = |rel: &str| {
            let path = root.join(rel);
            std::fs::create_dir_all(path.parent().unwrap()).unwrap();
            std::fs::write(&path, b"").unwrap();
        };
        make("2.1.295/9d64/claude.exe");
        make("2.1.308/a93d/claude.exe");
        // A newer version still downloading: no binary yet, so skipped.
        std::fs::create_dir_all(root.join("2.1.400/ffff")).unwrap();
        let (version, path) = newest(&root, &["claude.exe"]).unwrap();
        assert_eq!(version, "2.1.308");
        assert_eq!(path, root.join("2.1.308/a93d/claude.exe"));
        assert!(newest(&root.join("missing"), &["claude.exe"]).is_none());
        let _ = std::fs::remove_dir_all(&root);
    }

    /// The Claude app for Linux: `claude-code/<version>/<build>/claude`
    /// under `~/.config/Claude`, the folder the app looks in on Linux.
    #[test]
    fn finds_the_claude_apps_claude_code_as_linux_lays_it_out() {
        let root = std::env::temp_dir().join(format!("ai-apps-linux-{}", fastrand::u64(..)));
        let program = root.join("claude-code/2.1.330/fd32a5b15526/claude");
        std::fs::create_dir_all(program.parent().unwrap()).unwrap();
        std::fs::write(&program, b"").unwrap();
        let (version, path) = newest(&root.join("claude-code"), &["claude"]).unwrap();
        assert_eq!((version.as_str(), path), ("2.1.330", program));
        #[cfg(target_os = "linux")]
        assert!(claude_data_dirs().contains(&::dirs::config_dir().unwrap()));
        let _ = std::fs::remove_dir_all(&root);
    }
}
