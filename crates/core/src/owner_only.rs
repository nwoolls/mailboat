//! Folders and files only this user can open (DASA 1.9.1).
//!
//! On macOS and Linux: folders 0700, files 0600 (the mode bits; an access
//! list someone added by hand on macOS stays). A folder or file made by an
//! earlier version keeps the mode it was made with until it is set, so
//! startup sets them again. macOS already keeps `~/Library` private; Linux
//! doesn't keep `~/.local/share` so.
//!
//! On Windows the app's folders and files sit in the user's own profile
//! and take its permissions (the user, SYSTEM and administrators, so
//! backup and antivirus still work). Only a secret, the Google client
//! file, gets an access list of its own (`secret_file`): this user alone,
//! not inherited from the folder.

use std::path::Path;

/// Makes `dir` and any missing parents, then makes `dir` itself (not its
/// parents) this user's only: 0700 on macOS and Linux; on Windows it keeps
/// what it inherits from the user's profile. A link to a folder is left
/// alone, and so is the folder it points at (someone put it there on
/// purpose, perhaps to share it).
pub fn dir(dir: &Path) -> std::io::Result<()> {
    std::fs::create_dir_all(dir)?;
    #[cfg(unix)]
    if std::fs::symlink_metadata(dir)?.file_type().is_dir() {
        use std::os::unix::fs::PermissionsExt;
        std::fs::set_permissions(dir, std::fs::Permissions::from_mode(0o700))?;
    }
    Ok(())
}

/// Makes the file at `path`, if it's there, this user's only on macOS and
/// Linux (0600). On Windows it keeps what it inherits from the user's
/// profile. A file that isn't there is fine. A link is left alone (and so
/// is what it points at): the app makes none, so one there wasn't the
/// app's.
pub fn file(path: &Path) -> std::io::Result<()> {
    if !regular_file(path)? {
        return Ok(());
    }
    #[cfg(unix)]
    restrict(path)?;
    Ok(())
}

/// `file`, and on Windows an access list for this user alone as well
/// (nothing inherited, not SYSTEM or administrators): for a file holding a
/// secret (the Google client file).
pub fn secret_file(path: &Path) -> std::io::Result<()> {
    if !regular_file(path)? {
        return Ok(());
    }
    #[cfg(unix)]
    restrict(path)?;
    #[cfg(windows)]
    windows::owner_only(path)?;
    Ok(())
}

/// Whether `path` is a regular file (not a link, not missing).
fn regular_file(path: &Path) -> std::io::Result<bool> {
    match std::fs::symlink_metadata(path) {
        Ok(meta) => Ok(meta.file_type().is_file()),
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => Ok(false),
        Err(e) => Err(e),
    }
}

/// Sets the mode by path, and never opens the file: closing it would drop
/// every lock this process holds on it (that's how POSIX locks work), and
/// SQLite relies on its locks on the open mail cache. A link swapped in
/// between the check and here isn't followed (`AT_SYMLINK_NOFOLLOW`, which
/// the standard library doesn't offer).
#[cfg(unix)]
fn restrict(path: &Path) -> std::io::Result<()> {
    use std::os::unix::ffi::OsStrExt;
    let path = std::ffi::CString::new(path.as_os_str().as_bytes())?;
    // SAFETY: `path` is a C string that outlives the call.
    let set = unsafe {
        libc::fchmodat(
            libc::AT_FDCWD,
            path.as_ptr(),
            0o600,
            libc::AT_SYMLINK_NOFOLLOW,
        )
    };
    if set != 0 {
        return Err(std::io::Error::last_os_error());
    }
    Ok(())
}

/// Windows' access lists: a protected list (nothing inherited from the
/// folder) that lets this user, by their account's SID, do anything, and
/// nobody else anything.
#[cfg(windows)]
pub(crate) mod windows {
    use std::os::windows::ffi::OsStrExt;
    use std::path::Path;
    use windows_sys::Win32::Foundation::{CloseHandle, LocalFree, ERROR_SUCCESS, HANDLE};
    use windows_sys::Win32::Security::Authorization::{
        ConvertSidToStringSidW, ConvertStringSecurityDescriptorToSecurityDescriptorW,
        SetNamedSecurityInfoW, SDDL_REVISION_1, SE_FILE_OBJECT,
    };
    use windows_sys::Win32::Security::{
        GetSecurityDescriptorDacl, GetTokenInformation, TokenUser, ACL, DACL_SECURITY_INFORMATION,
        PROTECTED_DACL_SECURITY_INFORMATION, PSECURITY_DESCRIPTOR, SECURITY_ATTRIBUTES,
        TOKEN_QUERY, TOKEN_USER,
    };
    use windows_sys::Win32::System::Threading::{GetCurrentProcess, OpenProcessToken};

    fn wide(s: &str) -> Vec<u16> {
        s.encode_utf16().chain(std::iter::once(0)).collect()
    }

    fn last_error() -> std::io::Error {
        std::io::Error::last_os_error()
    }

    /// This user's SID as text (`S-1-5-21-…`).
    pub(crate) fn user_sid() -> std::io::Result<String> {
        // SAFETY: each call gets valid pointers to locals or to a buffer
        // of the size Windows asked for; the token handle and the string
        // Windows allocates are freed before returning.
        unsafe {
            let mut token: HANDLE = std::ptr::null_mut();
            if OpenProcessToken(GetCurrentProcess(), TOKEN_QUERY, &mut token) == 0 {
                return Err(last_error());
            }
            let mut len = 0u32;
            GetTokenInformation(token, TokenUser, std::ptr::null_mut(), 0, &mut len);
            if len == 0 {
                let e = last_error();
                CloseHandle(token);
                return Err(e);
            }
            // In `u64`s, so the buffer is aligned for `TOKEN_USER` (pointer
            // alignment), which a byte buffer doesn't promise.
            let mut buf = vec![0u64; (len as usize).div_ceil(8)];
            let ok = GetTokenInformation(token, TokenUser, buf.as_mut_ptr().cast(), len, &mut len);
            CloseHandle(token);
            if ok == 0 {
                return Err(last_error());
            }
            let user = &*(buf.as_ptr() as *const TOKEN_USER);
            let mut text: *mut u16 = std::ptr::null_mut();
            if ConvertSidToStringSidW(user.User.Sid, &mut text) == 0 {
                return Err(last_error());
            }
            let n = (0..).take_while(|&i| *text.add(i) != 0).count();
            let sid = String::from_utf16_lossy(std::slice::from_raw_parts(text, n));
            LocalFree(text.cast());
            Ok(sid)
        }
    }

    /// A security descriptor for a new kernel object (the AI apps' named
    /// pipe): a protected access list giving this user, by SID, full
    /// access, and nobody else any (not even the default read access
    /// everyone gets to a pipe). Freed when dropped. Not `Send`: build it
    /// right where the object is made.
    pub(crate) struct UserOnly {
        descriptor: PSECURITY_DESCRIPTOR,
        attributes: SECURITY_ATTRIBUTES,
    }

    impl UserOnly {
        pub(crate) fn new() -> std::io::Result<Self> {
            let sddl = wide(&format!("D:P(A;;FA;;;{})", user_sid()?));
            let mut descriptor: PSECURITY_DESCRIPTOR = std::ptr::null_mut();
            // SAFETY: valid pointers to locals; the descriptor Windows
            // allocates is owned by the value returned, which frees it.
            let made = unsafe {
                ConvertStringSecurityDescriptorToSecurityDescriptorW(
                    sddl.as_ptr(),
                    SDDL_REVISION_1,
                    &mut descriptor,
                    std::ptr::null_mut(),
                )
            };
            if made == 0 || descriptor.is_null() {
                return Err(last_error());
            }
            Ok(Self {
                descriptor,
                attributes: SECURITY_ATTRIBUTES {
                    nLength: std::mem::size_of::<SECURITY_ATTRIBUTES>() as u32,
                    lpSecurityDescriptor: descriptor,
                    bInheritHandle: 0,
                },
            })
        }

        /// The `SECURITY_ATTRIBUTES` to pass when making the object, valid
        /// while this value lives.
        pub(crate) fn attributes(&mut self) -> *mut std::ffi::c_void {
            (&mut self.attributes as *mut SECURITY_ATTRIBUTES).cast()
        }
    }

    impl Drop for UserOnly {
        fn drop(&mut self) {
            // SAFETY: allocated by Windows in `new`, freed once.
            unsafe { LocalFree(self.descriptor) };
        }
    }

    /// The access list described above, set on `path`.
    pub(crate) fn owner_only(path: &Path) -> std::io::Result<()> {
        let sddl = wide(&format!("D:P(A;;FA;;;{})", user_sid()?));
        let target: Vec<u16> = path.as_os_str().encode_wide().chain(Some(0)).collect();
        // SAFETY: the descriptor Windows builds from the SDDL text is
        // freed once its access list has been applied; the list points
        // into it, so it isn't used after.
        unsafe {
            let mut descriptor: PSECURITY_DESCRIPTOR = std::ptr::null_mut();
            if ConvertStringSecurityDescriptorToSecurityDescriptorW(
                sddl.as_ptr(),
                SDDL_REVISION_1,
                &mut descriptor,
                std::ptr::null_mut(),
            ) == 0
            {
                return Err(last_error());
            }
            let (mut present, mut defaulted) = (0, 0);
            let mut dacl: *mut ACL = std::ptr::null_mut();
            let got =
                GetSecurityDescriptorDacl(descriptor, &mut present, &mut dacl, &mut defaulted);
            let status = if got == 0 {
                Err(last_error())
            } else if present == 0 || dacl.is_null() {
                // Never set no list: on Windows that means anyone may open it.
                Err(std::io::Error::other("the access list didn't build"))
            } else {
                match SetNamedSecurityInfoW(
                    target.as_ptr(),
                    SE_FILE_OBJECT,
                    DACL_SECURITY_INFORMATION | PROTECTED_DACL_SECURITY_INFORMATION,
                    std::ptr::null_mut(),
                    std::ptr::null_mut(),
                    dacl,
                    std::ptr::null(),
                ) {
                    ERROR_SUCCESS => Ok(()),
                    code => Err(std::io::Error::from_raw_os_error(code as i32)),
                }
            };
            LocalFree(descriptor);
            status
        }
    }
}

#[cfg(test)]
pub(crate) mod tests {
    use super::*;

    fn temp(name: &str) -> std::path::PathBuf {
        let dir = std::env::temp_dir().join(format!(
            "owner-only-{name}-{}-{}",
            std::process::id(),
            fastrand::u32(..)
        ));
        let _ = std::fs::remove_dir_all(&dir);
        dir
    }

    #[cfg(unix)]
    fn mode(path: &Path) -> u32 {
        use std::os::unix::fs::PermissionsExt;
        std::fs::metadata(path).unwrap().permissions().mode() & 0o777
    }

    /// A folder made now, and one an earlier version made open, both end
    /// up 0700; its parent keeps the mode it had (set here, so the test
    /// doesn't depend on the umask). A link to a folder is left alone, and
    /// so is the folder it points at.
    #[cfg(unix)]
    #[test]
    fn folders_become_this_users_only_but_links_are_left_alone() {
        use std::os::unix::fs::PermissionsExt;
        let open = || std::fs::Permissions::from_mode(0o755);
        let root = temp("dir");
        std::fs::create_dir_all(&root).unwrap();
        std::fs::set_permissions(&root, open()).unwrap();
        let inner = root.join("inner");
        dir(&inner).unwrap();
        assert_eq!(mode(&inner), 0o700);
        std::fs::set_permissions(&inner, open()).unwrap();
        dir(&inner).unwrap();
        assert_eq!(mode(&inner), 0o700);
        assert_eq!(mode(&root), 0o755, "a parent keeps its own mode");

        let shared = root.join("shared");
        std::fs::create_dir(&shared).unwrap();
        std::fs::set_permissions(&shared, open()).unwrap();
        let link = root.join("linked");
        std::os::unix::fs::symlink(&shared, &link).unwrap();
        dir(&link).unwrap();
        assert_eq!(mode(&shared), 0o755);
        std::fs::remove_dir_all(&root).unwrap();
    }

    /// An open file becomes 0600; a missing one is fine; a link is left
    /// alone, and so is what it points at.
    #[cfg(unix)]
    #[test]
    fn files_become_this_users_only_but_links_are_left_alone() {
        use std::os::unix::fs::PermissionsExt;
        let root = temp("file");
        std::fs::create_dir_all(&root).unwrap();
        let path = root.join("a.json");
        std::fs::write(&path, "{}").unwrap();
        std::fs::set_permissions(&path, std::fs::Permissions::from_mode(0o644)).unwrap();
        file(&path).unwrap();
        assert_eq!(mode(&path), 0o600);
        file(&root.join("missing.json")).unwrap();
        // One this user may only write is still made 0600.
        std::fs::set_permissions(&path, std::fs::Permissions::from_mode(0o200)).unwrap();
        secret_file(&path).unwrap();
        assert_eq!(mode(&path), 0o600);

        let elsewhere = root.join("elsewhere.txt");
        std::fs::write(&elsewhere, "x").unwrap();
        std::fs::set_permissions(&elsewhere, std::fs::Permissions::from_mode(0o644)).unwrap();
        let link = root.join("link.json");
        std::os::unix::fs::symlink(&elsewhere, &link).unwrap();
        file(&link).unwrap();
        assert_eq!(mode(&elsewhere), 0o644);
        // One swapped in after the check isn't followed either. (Linux says
        // no; macOS changes the link itself.)
        let _ = restrict(&link);
        assert_eq!(mode(&elsewhere), 0o644);
        std::fs::remove_dir_all(&root).unwrap();
    }

    /// On Windows a secret's access list is protected (nothing inherited)
    /// and names this user alone, with full access; an ordinary file keeps
    /// what it inherits.
    #[cfg(windows)]
    #[test]
    fn secrets_get_an_access_list_for_this_user_alone() {
        let root = temp("acl");
        std::fs::create_dir_all(&root).unwrap();
        let path = root.join("a.json");
        std::fs::write(&path, "{}").unwrap();
        let inherited = read_dacl(&path);
        file(&path).unwrap();
        assert_eq!(read_dacl(&path), inherited);
        secret_file(&path).unwrap();
        assert_user_only(&read_dacl(&path));
        // Still this user's to read and write.
        std::fs::write(&path, "{\"a\":1}").unwrap();
        assert_eq!(std::fs::read_to_string(&path).unwrap(), "{\"a\":1}");
        std::fs::remove_dir_all(&root).unwrap();
    }

    /// The SDDL text of a protected list (`P` among the flags after `D:`,
    /// which may include others such as `AI`) with one entry: full access
    /// for this user. Windows writes some accounts' SIDs as an alias (the
    /// built-in Administrator, which CI runs as, is `LA`), so the expected
    /// entry goes through the same conversion before comparing.
    #[cfg(windows)]
    pub(crate) fn assert_user_only(sddl: &str) {
        let entries = |text: &str| -> String {
            let (flags, rest) = text
                .strip_prefix("D:")
                .and_then(|rest| rest.split_once('('))
                .unwrap_or_else(|| panic!("no entries: {text}"));
            assert!(flags.contains('P'), "not protected: {text}");
            format!("({rest}")
        };
        let sid = windows::user_sid().unwrap();
        let expected = as_windows_writes_it(&format!("D:P(A;;FA;;;{sid})"));
        assert_eq!(entries(sddl), entries(&expected), "{sddl}");
    }

    /// The access list of an open kernel object (a pipe), as SDDL text.
    #[cfg(windows)]
    pub(crate) fn handle_dacl(handle: std::os::windows::io::RawHandle) -> String {
        use windows_sys::Win32::Foundation::{LocalFree, ERROR_SUCCESS};
        use windows_sys::Win32::Security::Authorization::{
            ConvertSecurityDescriptorToStringSecurityDescriptorW, GetSecurityInfo, SDDL_REVISION_1,
            SE_KERNEL_OBJECT,
        };
        use windows_sys::Win32::Security::{DACL_SECURITY_INFORMATION, PSECURITY_DESCRIPTOR};
        // SAFETY: a live handle and pointers to locals; both buffers
        // Windows allocates are freed before returning.
        unsafe {
            let mut descriptor: PSECURITY_DESCRIPTOR = std::ptr::null_mut();
            let status = GetSecurityInfo(
                handle,
                SE_KERNEL_OBJECT,
                DACL_SECURITY_INFORMATION,
                std::ptr::null_mut(),
                std::ptr::null_mut(),
                std::ptr::null_mut(),
                std::ptr::null_mut(),
                &mut descriptor,
            );
            assert_eq!(status, ERROR_SUCCESS);
            let mut text: *mut u16 = std::ptr::null_mut();
            let mut len = 0u32;
            assert_ne!(
                ConvertSecurityDescriptorToStringSecurityDescriptorW(
                    descriptor,
                    SDDL_REVISION_1,
                    DACL_SECURITY_INFORMATION,
                    &mut text,
                    &mut len,
                ),
                0
            );
            let n = (0..).take_while(|&i| *text.add(i) != 0).count();
            let sddl = String::from_utf16_lossy(std::slice::from_raw_parts(text, n));
            LocalFree(text.cast());
            LocalFree(descriptor);
            sddl
        }
    }

    /// `sddl` read into a security descriptor and written back as text.
    #[cfg(windows)]
    fn as_windows_writes_it(sddl: &str) -> String {
        use windows_sys::Win32::Foundation::LocalFree;
        use windows_sys::Win32::Security::Authorization::{
            ConvertSecurityDescriptorToStringSecurityDescriptorW,
            ConvertStringSecurityDescriptorToSecurityDescriptorW, SDDL_REVISION_1,
        };
        use windows_sys::Win32::Security::{DACL_SECURITY_INFORMATION, PSECURITY_DESCRIPTOR};
        let wide: Vec<u16> = sddl.encode_utf16().chain(Some(0)).collect();
        // SAFETY: valid pointers to locals; both buffers Windows allocates
        // are freed before returning.
        unsafe {
            let mut descriptor: PSECURITY_DESCRIPTOR = std::ptr::null_mut();
            assert_ne!(
                ConvertStringSecurityDescriptorToSecurityDescriptorW(
                    wide.as_ptr(),
                    SDDL_REVISION_1,
                    &mut descriptor,
                    std::ptr::null_mut(),
                ),
                0
            );
            let mut text: *mut u16 = std::ptr::null_mut();
            let mut len = 0u32;
            assert_ne!(
                ConvertSecurityDescriptorToStringSecurityDescriptorW(
                    descriptor,
                    SDDL_REVISION_1,
                    DACL_SECURITY_INFORMATION,
                    &mut text,
                    &mut len,
                ),
                0
            );
            let n = (0..).take_while(|&i| *text.add(i) != 0).count();
            let out = String::from_utf16_lossy(std::slice::from_raw_parts(text, n));
            LocalFree(text.cast());
            LocalFree(descriptor);
            out
        }
    }

    /// The file's access list as SDDL text.
    #[cfg(windows)]
    pub(crate) fn read_dacl(path: &Path) -> String {
        use std::os::windows::ffi::OsStrExt;
        use windows_sys::Win32::Foundation::{LocalFree, ERROR_SUCCESS};
        use windows_sys::Win32::Security::Authorization::{
            ConvertSecurityDescriptorToStringSecurityDescriptorW, GetNamedSecurityInfoW,
            SDDL_REVISION_1, SE_FILE_OBJECT,
        };
        use windows_sys::Win32::Security::{DACL_SECURITY_INFORMATION, PSECURITY_DESCRIPTOR};
        let target: Vec<u16> = path.as_os_str().encode_wide().chain(Some(0)).collect();
        // SAFETY: valid pointers to locals; both buffers Windows allocates
        // are freed before returning.
        unsafe {
            let mut descriptor: PSECURITY_DESCRIPTOR = std::ptr::null_mut();
            let status = GetNamedSecurityInfoW(
                target.as_ptr(),
                SE_FILE_OBJECT,
                DACL_SECURITY_INFORMATION,
                std::ptr::null_mut(),
                std::ptr::null_mut(),
                std::ptr::null_mut(),
                std::ptr::null_mut(),
                &mut descriptor,
            );
            assert_eq!(status, ERROR_SUCCESS);
            let mut text: *mut u16 = std::ptr::null_mut();
            let mut len = 0u32;
            assert_ne!(
                ConvertSecurityDescriptorToStringSecurityDescriptorW(
                    descriptor,
                    SDDL_REVISION_1,
                    DACL_SECURITY_INFORMATION,
                    &mut text,
                    &mut len,
                ),
                0
            );
            let n = (0..).take_while(|&i| *text.add(i) != 0).count();
            let sddl = String::from_utf16_lossy(std::slice::from_raw_parts(text, n));
            LocalFree(text.cast());
            LocalFree(descriptor);
            sddl
        }
    }
}
