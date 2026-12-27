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

use std::os::unix::fs::PermissionsExt;
use std::path::Path;
use std::process::Command;

use crate::error::{CoreError, Result};

/// By their full paths: `pkexec` would look a bare name up in this process's
/// own `PATH`, and run what it finds there as the administrator.
const PKEXEC: &str = "/usr/bin/pkexec";
const RPM: &str = "/usr/bin/rpm";

/// How every `.rpm` file starts.
const RPM_MAGIC: [u8; 4] = [0xED, 0xAB, 0xEE, 0xDB];

/// Installs the package in `bytes`, once `verify` has passed the updater's
/// signature over it: `rpm` is told not to look for one. `plugin` is the
/// updater plugin's own way, which gets its turn only when `pkexec` was never
/// started (it isn't there, or the package couldn't be written), since it
/// tries other folders and other ways to ask for the administrator's rights.
///
/// Once `pkexec` has run, its answer is final. 127 can mean that it didn't
/// get the rights, that the question was canceled (reported for KDE; others
/// answer 126), or that the program it ran answered 127. Going on after one
/// could ask again after a "no", or install twice.
pub fn install(
    bytes: &[u8],
    verify: impl FnOnce(&[u8]) -> Result<()>,
    plugin: impl FnOnce(&[u8]) -> Result<()>,
) -> Result<()> {
    install_with(
        Path::new(PKEXEC),
        &std::env::temp_dir(),
        bytes,
        verify,
        plugin,
    )
}

fn install_with(
    pkexec: &Path,
    temp: &Path,
    bytes: &[u8],
    verify: impl FnOnce(&[u8]) -> Result<()>,
    plugin: impl FnOnce(&[u8]) -> Result<()>,
) -> Result<()> {
    verify(bytes)?;
    // Before the person is asked for a password.
    if !bytes.starts_with(&RPM_MAGIC) {
        return Err(failed());
    }
    match run(pkexec, temp, bytes) {
        Ok(true) => Ok(()),
        Ok(false) => Err(failed()),
        Err(_) => plugin(bytes),
    }
}

/// Runs `rpm` on the package as the administrator, and says whether it
/// installed it. An error means that nothing was started.
fn run(pkexec: &Path, temp: &Path, bytes: &[u8]) -> std::io::Result<bool> {
    // A folder only this user can open, whatever the system's defaults, so
    // that nobody else can swap the package while the question is on screen.
    // Removed at the end.
    let dir = tempfile::Builder::new()
        .prefix("rpm-update-")
        .permissions(std::fs::Permissions::from_mode(0o700))
        .tempdir_in(temp)?;
    let package = dir.path().join("package.rpm");
    std::fs::write(&package, bytes)?;
    let mut child = Command::new(pkexec)
        .args([RPM, "-U", "--nosignature"])
        .arg(&package)
        .spawn()?;
    // Not `status()`: it would report a lost answer as if nothing had started.
    Ok(child.wait().is_ok_and(|status| status.success()))
}

fn failed() -> CoreError {
    CoreError::Other("The update failed.".into())
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::cell::Cell;
    use std::path::PathBuf;

    const PACKAGE: &[u8] = b"\xED\xAB\xEE\xDBpackage";

    /// A stand-in for `pkexec` that keeps what it was asked to run, the
    /// package and its folder's permissions beside itself, then answers `code`.
    fn answering(code: i32) -> (tempfile::TempDir, PathBuf) {
        let dir = tempfile::tempdir().unwrap();
        let program = dir.path().join("pkexec");
        let kept = dir.path().display();
        std::fs::write(
            &program,
            format!(
                "#!/bin/sh\n\
                 echo \"$1 $2 $3 $#\" > '{kept}/asked'\n\
                 echo \"$4\" > '{kept}/path'\n\
                 cp \"$4\" '{kept}/package'\n\
                 ls -ld \"$(dirname \"$4\")\" | cut -c1-10 > '{kept}/folder'\n\
                 exit {code}\n"
            ),
        )
        .unwrap();
        std::fs::set_permissions(&program, std::fs::Permissions::from_mode(0o755)).unwrap();
        (dir, program)
    }

    /// What came of it, and whether the plugin had its turn.
    fn installing(pkexec: &Path, temp: &Path, bytes: &[u8], signed: bool) -> (bool, bool) {
        let plugin = Cell::new(false);
        let result = install_with(
            pkexec,
            temp,
            bytes,
            |checked| {
                assert_eq!(checked, bytes);
                signed.then_some(()).ok_or_else(failed)
            },
            |handed| {
                assert_eq!(handed, bytes);
                plugin.set(true);
                Ok(())
            },
        );
        (result.is_ok(), plugin.get())
    }

    #[test]
    fn installs_the_package_without_asking_rpm_for_a_signature() {
        let (dir, program) = answering(0);
        assert_eq!(
            installing(&program, dir.path(), PACKAGE, true),
            (true, false)
        );
        let read = |name: &str| std::fs::read(dir.path().join(name)).unwrap();
        assert_eq!(read("asked"), b"/usr/bin/rpm -U --nosignature 4\n");
        assert_eq!(read("package"), PACKAGE);
        assert_eq!(read("folder"), b"drwx------\n");
        // Nothing of it stays behind.
        let path = String::from_utf8(read("path")).unwrap();
        assert!(!Path::new(path.trim()).exists());
    }

    #[test]
    fn nothing_runs_without_the_updaters_signature_or_for_another_kind_of_file() {
        let (dir, program) = answering(0);
        for (bytes, signed) in [(PACKAGE, false), (b"!<arch>\ndebian".as_slice(), true)] {
            assert_eq!(
                installing(&program, dir.path(), bytes, signed),
                (false, false)
            );
        }
        assert!(!dir.path().join("asked").exists());
    }

    #[test]
    fn a_no_to_the_question_or_from_rpm_ends_it() {
        for code in [126, 127, 1] {
            let (dir, program) = answering(code);
            assert_eq!(
                installing(&program, dir.path(), PACKAGE, true),
                (false, false)
            );
        }
    }

    #[test]
    fn the_plugin_gets_its_turn_when_nothing_could_run() {
        let (dir, program) = answering(0);
        let missing = dir.path().join("none");
        assert_eq!(
            installing(&missing, dir.path(), PACKAGE, true),
            (true, true)
        );
        // no place for the package
        assert_eq!(installing(&program, &missing, PACKAGE, true), (true, true));
        assert!(!dir.path().join("asked").exists());
    }
}
