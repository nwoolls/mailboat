//! Installing an update that came as an `.rpm` (Linux).
//!
//! The updater plugin runs `rpm -U` on the package. Since RPM 6, a system can
//! refuse a package without an RPM signature from a key it knows, and Fedora
//! does from version 45: every update failed there with "does not verify: no
//! signature" (2026-12-26). The app's packages have none; what vouches for an
//! update is the updater's own signature. So the app checks that one, then
//! tells `rpm` not to ask for its own. `rpm` still checks the package's digests.
//!
//! A workaround until the plugin does this itself: then this module and its
//! caller (`install_package` in the app layer) go (docs/ROADMAP.md, "Issues
//! filed upstream").

use std::io::ErrorKind;
use std::path::Path;
use std::process::Command;

/// What came of asking for the administrator's rights and installing.
#[derive(Debug, PartialEq, Eq)]
pub enum Install {
    Done,
    /// The rights couldn't be asked for or weren't given (no `pkexec`, no
    /// window to ask in, a wrong password): nothing ran, so another way of
    /// asking may still work.
    NotAllowed,
    /// The person dismissed the question, or `rpm` ran and refused.
    Failed,
}

/// `pkexec`'s own answer when it didn't get the rights. (It answers 126 when
/// the question was dismissed, and otherwise what the program answered.)
const NOT_AUTHORIZED: i32 = 127;

/// Installs the package in `bytes`, whose updater signature the caller has
/// just checked.
pub fn install(bytes: &[u8]) -> std::io::Result<Install> {
    install_with(Path::new("pkexec"), bytes)
}

fn install_with(pkexec: &Path, bytes: &[u8]) -> std::io::Result<Install> {
    // A folder only this user can open, removed at the end.
    let dir = tempfile::Builder::new().prefix("rpm-update-").tempdir()?;
    let package = dir.path().join("package.rpm");
    std::fs::write(&package, bytes)?;
    let status = Command::new(pkexec)
        .args(["rpm", "-U", "--nosignature"])
        .arg(&package)
        .status();
    Ok(match status {
        Ok(status) if status.success() => Install::Done,
        Ok(status) if status.code() == Some(NOT_AUTHORIZED) => Install::NotAllowed,
        Ok(_) => Install::Failed,
        Err(e) if e.kind() == ErrorKind::NotFound => Install::NotAllowed,
        Err(e) => return Err(e),
    })
}

#[cfg(all(test, unix))]
mod tests {
    use super::*;
    use std::os::unix::fs::PermissionsExt;

    /// A stand-in for `pkexec` that keeps what it was asked to run, and the
    /// package, beside itself, then answers `code`.
    fn answering(code: i32) -> (tempfile::TempDir, std::path::PathBuf) {
        let dir = tempfile::tempdir().unwrap();
        let program = dir.path().join("pkexec");
        let kept = dir.path().display();
        std::fs::write(
            &program,
            format!("#!/bin/sh\necho \"$1 $2 $3 $#\" > '{kept}/asked'\necho \"$4\" > '{kept}/path'\ncp \"$4\" '{kept}/package'\nexit {code}\n"),
        )
        .unwrap();
        std::fs::set_permissions(&program, std::fs::Permissions::from_mode(0o755)).unwrap();
        (dir, program)
    }

    #[test]
    fn installs_the_package_without_asking_rpm_for_a_signature() {
        let (dir, program) = answering(0);
        assert_eq!(install_with(&program, b"package").unwrap(), Install::Done);
        let read = |name: &str| std::fs::read_to_string(dir.path().join(name)).unwrap();
        assert_eq!(read("asked"), "rpm -U --nosignature 4\n");
        assert_eq!(read("package"), "package");
        // Nothing of it stays behind.
        assert!(!Path::new(read("path").trim()).exists());
    }

    #[test]
    fn a_dismissed_question_or_a_refusal_by_rpm_ends_it() {
        for code in [126, 1] {
            let (_dir, program) = answering(code);
            assert_eq!(install_with(&program, b"x").unwrap(), Install::Failed);
        }
    }

    #[test]
    fn without_the_rights_another_way_of_asking_is_left() {
        let (dir, program) = answering(127);
        assert_eq!(install_with(&program, b"x").unwrap(), Install::NotAllowed);
        let missing = dir.path().join("none");
        assert_eq!(install_with(&missing, b"x").unwrap(), Install::NotAllowed);
    }
}
