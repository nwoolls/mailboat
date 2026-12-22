//! Finding the mailboxes in what the person picked: an Apple Mail export,
//! a folder holding several, or a single mbox file.
//!
//! Apple Mail's Export Mailbox writes a folder named after the mailbox with
//! `.mbox` on the end, holding a file named `mbox` (the emails) and a
//! `table_of_contents` for Mail itself. With "Export all subfolders", each
//! subfolder is written the same way inside its parent's folder. To be safe
//! with other layouts, a plain folder holding `.mbox` folders counts as a
//! level of the tree too, and a file ending in `.mbox` counts as a mailbox
//! of its own (how other mail apps export one).

use std::path::{Path, PathBuf};

use crate::error::{CoreError, Result};

/// One mailbox of an export.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct FoundMailbox {
    /// Its name and the names of the folders it's in, outermost first.
    pub path: Vec<String>,
    /// The mbox file holding its emails.
    pub file: PathBuf,
}

/// Deepest folder level looked into.
const MAX_DEPTH: usize = 32;

/// Every mailbox in `picked`, parents before their subfolders, siblings in
/// name order.
pub fn find(picked: &Path) -> Result<Vec<FoundMailbox>> {
    let meta = std::fs::metadata(picked)
        .map_err(|e| CoreError::NotFound(format!("{}: {e}", super::mbox::file_name(picked))))?;
    let mut found = Vec::new();
    if meta.is_file() {
        if !has_mbox_extension(picked) {
            return Err(CoreError::Invalid(
                "choose a mailbox Apple Mail exported (a folder ending in .mbox)".into(),
            ));
        }
        found.push(FoundMailbox {
            path: vec![stem(picked)],
            file: picked.to_path_buf(),
        });
        return Ok(found);
    }
    if is_mbox_dir(picked) {
        let name = stem(picked);
        if let Some(file) = mbox_file(picked) {
            found.push(FoundMailbox {
                path: vec![name.clone()],
                file,
            });
        }
        walk(picked, &[name], 1, &mut found);
    } else {
        walk(picked, &[], 0, &mut found);
    }
    if found.is_empty() {
        return Err(CoreError::Invalid(
            "no mailboxes found: choose a mailbox Apple Mail exported (a folder ending in .mbox)"
                .into(),
        ));
    }
    Ok(found)
}

/// The `mbox` file inside an exported mailbox's folder, if it's a file of
/// its own (a link to one elsewhere isn't followed).
fn mbox_file(dir: &Path) -> Option<PathBuf> {
    let file = dir.join("mbox");
    std::fs::symlink_metadata(&file)
        .is_ok_and(|m| m.file_type().is_file())
        .then_some(file)
}

fn walk(dir: &Path, prefix: &[String], depth: usize, found: &mut Vec<FoundMailbox>) {
    if depth > MAX_DEPTH {
        return;
    }
    let Ok(entries) = std::fs::read_dir(dir) else {
        return;
    };
    // Links are left alone, so nothing outside what was picked is read
    // (each email read later is also checked against its fingerprint).
    let mut entries: Vec<(PathBuf, std::fs::FileType)> = entries
        .filter_map(|e| e.ok())
        .filter_map(|e| e.file_type().ok().map(|t| (e.path(), t)))
        .filter(|(_, t)| !t.is_symlink())
        .collect();
    // By name without `.mbox`, a mailbox before a plain folder of the same
    // name, so a parent comes before what's inside it.
    entries.sort_by_key(|(p, _)| (stem(p).to_lowercase(), !has_mbox_extension(p)));
    for (entry, kind) in entries {
        let name = entry
            .file_name()
            .map(|n| n.to_string_lossy().into_owned())
            .unwrap_or_default();
        if name.starts_with('.') {
            continue;
        }
        let mut path = prefix.to_vec();
        if kind.is_dir() {
            if has_mbox_extension(&entry) {
                path.push(stem(&entry));
                if let Some(file) = mbox_file(&entry) {
                    found.push(FoundMailbox {
                        path: path.clone(),
                        file,
                    });
                }
                walk(&entry, &path, depth + 1, found);
            } else {
                path.push(name);
                walk(&entry, &path, depth + 1, found);
            }
        } else if kind.is_file() && has_mbox_extension(&entry) {
            path.push(stem(&entry));
            found.push(FoundMailbox { path, file: entry });
        }
    }
}

fn has_mbox_extension(path: &Path) -> bool {
    path.extension()
        .is_some_and(|e| e.eq_ignore_ascii_case("mbox"))
}

fn is_mbox_dir(path: &Path) -> bool {
    path.is_dir() && has_mbox_extension(path)
}

/// The name without `.mbox`.
fn stem(path: &Path) -> String {
    let name = path
        .file_name()
        .map(|n| n.to_string_lossy().into_owned())
        .unwrap_or_default();
    match name.len().checked_sub(5) {
        Some(cut) if name.is_char_boundary(cut) && name[cut..].eq_ignore_ascii_case(".mbox") => {
            name[..cut].to_string()
        }
        _ => name,
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn mailbox(dir: &Path) {
        std::fs::create_dir_all(dir).unwrap();
        std::fs::write(dir.join("mbox"), "").unwrap();
        std::fs::write(dir.join("table_of_contents"), "").unwrap();
    }

    fn paths(found: &[FoundMailbox]) -> Vec<String> {
        found.iter().map(|m| m.path.join("/")).collect()
    }

    #[test]
    fn an_apple_mail_export_with_subfolders() {
        let root = tempfile::tempdir().unwrap();
        let inbox = root.path().join("Inbox.mbox");
        mailbox(&inbox);
        mailbox(&inbox.join("Clients.mbox"));
        mailbox(&inbox.join("Clients.mbox").join("Fernhill.mbox"));
        mailbox(&inbox.join("Receipts.mbox"));
        let found = find(&inbox).unwrap();
        assert_eq!(
            paths(&found),
            [
                "Inbox",
                "Inbox/Clients",
                "Inbox/Clients/Fernhill",
                "Inbox/Receipts"
            ]
        );
        assert_eq!(found[2].file, inbox.join("Clients.mbox/Fernhill.mbox/mbox"));
    }

    #[test]
    fn the_folder_the_export_was_saved_in() {
        let root = tempfile::tempdir().unwrap();
        mailbox(&root.path().join("Inbox.mbox"));
        mailbox(&root.path().join("Inbox").join("Travel.mbox"));
        std::fs::write(root.path().join("notes.txt"), "").unwrap();
        std::fs::write(root.path().join(".DS_Store"), "").unwrap();
        let found = find(root.path()).unwrap();
        assert_eq!(paths(&found), ["Inbox", "Inbox/Travel"]);
    }

    #[test]
    fn a_single_mbox_file() {
        let root = tempfile::tempdir().unwrap();
        let file = root.path().join("Archive.mbox");
        std::fs::write(&file, "").unwrap();
        let found = find(&file).unwrap();
        assert_eq!(paths(&found), ["Archive"]);
        assert_eq!(found[0].file, file);
    }

    #[test]
    fn a_file_must_be_an_mbox_and_links_are_not_followed() {
        let root = tempfile::tempdir().unwrap();
        let notes = root.path().join("notes.txt");
        std::fs::write(&notes, "").unwrap();
        assert!(matches!(find(&notes), Err(CoreError::Invalid(_))));

        let outside = tempfile::tempdir().unwrap();
        mailbox(&outside.path().join("Elsewhere.mbox"));
        let picked = root.path().join("Inbox.mbox");
        mailbox(&picked);
        #[cfg(unix)]
        {
            std::os::unix::fs::symlink(
                outside.path().join("Elsewhere.mbox"),
                picked.join("Linked.mbox"),
            )
            .unwrap();
            // A mailbox whose emails are a link to a file elsewhere.
            let linked = picked.join("Payload.mbox");
            std::fs::create_dir_all(&linked).unwrap();
            std::os::unix::fs::symlink(
                outside.path().join("Elsewhere.mbox/mbox"),
                linked.join("mbox"),
            )
            .unwrap();
        }
        assert_eq!(paths(&find(&picked).unwrap()), ["Inbox"]);
    }

    #[test]
    fn a_folder_with_no_mailboxes_says_so() {
        let root = tempfile::tempdir().unwrap();
        std::fs::write(root.path().join("photo.jpg"), "").unwrap();
        assert!(matches!(find(root.path()), Err(CoreError::Invalid(_))));
    }
}
