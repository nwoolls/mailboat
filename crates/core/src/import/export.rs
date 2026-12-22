//! Finding the mailboxes in what the person picked: an Apple Mail export,
//! a folder holding several, or a single mbox file.
//!
//! Apple Mail's Export Mailbox writes a folder named after the mailbox with
//! `.mbox` on the end, holding a file named `mbox` (the emails) and a
//! `table_of_contents` for Mail itself. Mail writes each selected mailbox
//! that way, side by side, and a subfolder's `.mbox` inside a plain folder
//! named after its parent (`Inbox/Child.mbox` next to `Inbox.mbox`), so a
//! plain folder holding `.mbox` folders counts as a level of the tree. A
//! subfolder's `.mbox` inside its parent's `.mbox` folder (an older layout)
//! is read too, and a file ending in `.mbox` counts as a mailbox of its own
//! (how other mail apps export one).
//!
//! Mail splits a large mailbox into parts of about 2 GB: `Inbox.mbox`,
//! `Inbox 2.mbox`, `Inbox 3.mbox`, each holding different emails. A mailbox
//! named like that next to its first part is taken as one of its parts and
//! goes where the first part goes. While it exports, Mail writes a mailbox
//! as `Name.partial.mbox` and renames it when it's done, so one by that name
//! is left out and counted as still being exported.
//!
//! A file name can't hold `/`, so Mail writes a mailbox named `A/C` as
//! `A÷C.mbox`; the name the person gave it is put back for the screen and
//! its label (where a `/` becomes `-`, as Gmail would read it as nesting).

use std::collections::HashSet;

use std::path::{Path, PathBuf};

use crate::error::{CoreError, Result};

/// One mailbox of an export.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct FoundMailbox {
    /// Its name and the names of the folders it's in, outermost first.
    pub path: Vec<String>,
    /// The mbox file holding its emails.
    pub file: PathBuf,
    /// The path its label and place come from, with the names the person
    /// gave (`÷` back to `/`): `path`, or for a part of a mailbox Mail split
    /// (`Inbox 2`), the first part's (`Inbox`).
    pub label_path: Vec<String>,
    /// Which part it is (2, 3, …) of a mailbox Mail split; none otherwise.
    pub part: Option<u32>,
}

/// What a pick holds.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Found {
    pub mailboxes: Vec<FoundMailbox>,
    /// Mailboxes Mail is still writing (`.partial.mbox`), left out.
    pub still_exporting: u32,
    /// When a single exported mailbox was picked: the folder it's in, if
    /// other exports are saved there too, and how many.
    pub beside: Option<(PathBuf, u32)>,
}

/// Deepest folder level looked into.
const MAX_DEPTH: usize = 32;

/// Every mailbox in `picked`, parents before their subfolders, siblings in
/// name order.
pub fn find(picked: &Path) -> Result<Vec<FoundMailbox>> {
    Ok(find_all(picked)?.mailboxes)
}

/// [`find`], with what was left out or lies beside the pick.
pub fn find_all(picked: &Path) -> Result<Found> {
    let meta = std::fs::metadata(picked)
        .map_err(|e| CoreError::NotFound(format!("{}: {e}", super::mbox::file_name(picked))))?;
    // Mail renames it when it's done, so this path is soon gone.
    if has_mbox_extension(picked) && is_partial(picked) {
        return Err(CoreError::Invalid(
            "Mail is still exporting this mailbox: choose it again once Mail has finished".into(),
        ));
    }
    let mut walk_state = Walk::default();
    let mut beside = None;
    if meta.is_file() {
        if !has_mbox_extension(picked) {
            return Err(CoreError::Invalid(
                "choose a mailbox Apple Mail exported (a folder ending in .mbox)".into(),
            ));
        }
        walk_state
            .found
            .push(mailbox(vec![stem(picked)], picked.to_path_buf()));
        beside = others_beside(picked);
    } else if is_mbox_dir(picked) {
        let name = stem(picked);
        if let Some(file) = mbox_file(picked) {
            walk_state.found.push(mailbox(vec![name.clone()], file));
        }
        walk(picked, &[name], 1, &mut walk_state);
        beside = others_beside(picked);
    } else {
        walk(picked, &[], 0, &mut walk_state);
    }
    let Walk {
        mut found,
        still_exporting,
    } = walk_state;
    if found.is_empty() && still_exporting == 0 {
        return Err(CoreError::Invalid(
            "no mailboxes found: choose a mailbox Apple Mail exported (a folder ending in .mbox)"
                .into(),
        ));
    }
    join_parts(&mut found);
    Ok(Found {
        mailboxes: found,
        still_exporting,
        beside,
    })
}

#[derive(Default)]
struct Walk {
    found: Vec<FoundMailbox>,
    still_exporting: u32,
}

fn mailbox(path: Vec<String>, file: PathBuf) -> FoundMailbox {
    FoundMailbox {
        label_path: path.clone(),
        path,
        file,
        part: None,
    }
}

/// `Inbox 2` → (`Inbox`, 2): how Mail names the parts after the first.
fn split_part(name: &str) -> Option<(&str, u32)> {
    let (base, n) = name.rsplit_once(' ')?;
    if base.trim().is_empty() || n.is_empty() || !n.bytes().all(|b| b.is_ascii_digit()) {
        return None;
    }
    let n: u32 = n.parse().ok()?;
    (n >= 2).then_some((base, n))
}

/// Points each part of a split mailbox at its first part, for its label
/// and place, and so does what's inside a part's folder.
fn join_parts(found: &mut [FoundMailbox]) {
    let paths: HashSet<Vec<String>> = found.iter().map(|m| m.path.clone()).collect();
    for m in found.iter_mut() {
        let mut label_path: Vec<String> = Vec::with_capacity(m.path.len());
        for (i, name) in m.path.iter().enumerate() {
            let first = split_part(name).filter(|(base, _)| {
                let mut sibling = m.path[..i].to_vec();
                sibling.push(base.to_string());
                paths.contains(&sibling)
            });
            match first {
                Some((base, n)) => {
                    label_path.push(given_name(base));
                    if i + 1 == m.path.len() {
                        m.part = Some(n);
                    }
                }
                None => label_path.push(given_name(name)),
            }
        }
        m.label_path = label_path;
    }
}

/// The mailbox's name as the person gave it: Mail writes a `/` in it as
/// `÷`, since a file name can't hold one.
fn given_name(file_name: &str) -> String {
    file_name.replace('÷', "/")
}

/// When one exported mailbox was picked: its folder and how many other
/// exports are saved there, if any.
fn others_beside(picked: &Path) -> Option<(PathBuf, u32)> {
    let folder = picked.parent()?;
    let entries = std::fs::read_dir(folder).ok()?;
    let others = entries
        .filter_map(|e| e.ok())
        .filter(|e| e.path() != picked)
        .filter(|e| e.file_type().is_ok_and(|t| !t.is_symlink()))
        .filter(|e| has_mbox_extension(&e.path()) && !is_partial(&e.path()))
        .filter(|e| !e.file_name().to_string_lossy().starts_with('.'))
        .count() as u32;
    (others > 0).then(|| (folder.to_path_buf(), others))
}

/// Whether the folder beside a picked mailbox may be opened up for Add
/// all: never a whole disk or a mounted volume's top, whose scan would
/// reach far past what the person picked.
pub fn may_open_beside(folder: &Path) -> bool {
    // Resolved first: `/Volumes/Macintosh HD` is a link to the whole disk.
    let Ok(folder) = std::fs::canonicalize(folder) else {
        return false;
    };
    let Some(parent) = folder.parent() else {
        return false;
    };
    !mount_root(&folder, parent)
}

#[cfg(unix)]
fn mount_root(folder: &Path, parent: &Path) -> bool {
    use std::os::unix::fs::MetadataExt;
    match (std::fs::metadata(folder), std::fs::metadata(parent)) {
        (Ok(f), Ok(p)) => f.dev() != p.dev(),
        // Unreadable: not opened up.
        _ => true,
    }
}

#[cfg(not(unix))]
fn mount_root(_folder: &Path, _parent: &Path) -> bool {
    // A drive's top has no parent, which `may_open_beside` already refuses.
    false
}

/// A mailbox Mail is still writing: `Name.partial.mbox`.
fn is_partial(path: &Path) -> bool {
    let name = stem(path);
    // `get`, so a name with a character of several bytes near its end (`÷`)
    // is compared, not cut through.
    name.len() > 8
        && name
            .get(name.len() - 8..)
            .is_some_and(|end| end.eq_ignore_ascii_case(".partial"))
}

/// The `mbox` file inside an exported mailbox's folder, if it's a file of
/// its own (a link to one elsewhere isn't followed).
fn mbox_file(dir: &Path) -> Option<PathBuf> {
    let file = dir.join("mbox");
    std::fs::symlink_metadata(&file)
        .is_ok_and(|m| m.file_type().is_file())
        .then_some(file)
}

fn walk(dir: &Path, prefix: &[String], depth: usize, found: &mut Walk) {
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
    // By name without `.mbox`, a mailbox and its parts (`Inbox 2`) before a
    // plain folder of the same name, so a parent comes before what's inside
    // it and the parts of a split mailbox stay together.
    entries.sort_by_key(|(p, _)| {
        let name = stem(p).to_lowercase();
        let (base, part) = match split_part(&name) {
            Some((base, n)) => (base.to_string(), n),
            None => (name.clone(), 0),
        };
        (base, !has_mbox_extension(p), part, name)
    });
    for (entry, kind) in entries {
        let name = entry
            .file_name()
            .map(|n| n.to_string_lossy().into_owned())
            .unwrap_or_default();
        if name.starts_with('.') {
            continue;
        }
        let mut path = prefix.to_vec();
        if has_mbox_extension(&entry) && is_partial(&entry) {
            found.still_exporting += 1;
            continue;
        }
        if kind.is_dir() {
            if has_mbox_extension(&entry) {
                path.push(stem(&entry));
                if let Some(file) = mbox_file(&entry) {
                    found.found.push(mailbox(path.clone(), file));
                }
                walk(&entry, &path, depth + 1, found);
            } else {
                path.push(name);
                walk(&entry, &path, depth + 1, found);
            }
        } else if kind.is_file() && has_mbox_extension(&entry) {
            path.push(stem(&entry));
            found.found.push(mailbox(path, entry));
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
    fn mails_own_layout_with_parts_and_an_export_still_running() {
        // As Mail writes several selected mailboxes: each a .mbox side by
        // side, a subfolder's in a plain folder named after its parent, a
        // large mailbox split into parts, one mailbox still being written.
        let root = tempfile::tempdir().unwrap();
        let r = root.path();
        mailbox(&r.join("Inbox.mbox"));
        mailbox(&r.join("Inbox 2.mbox"));
        mailbox(&r.join("Inbox 3.mbox"));
        mailbox(&r.join("Inbox").join("Clients.mbox"));
        mailbox(&r.join("Inbox").join("Clients 2.mbox"));
        mailbox(&r.join("Inbox").join("Travel 2024.mbox"));
        mailbox(&r.join("Receipts.partial.mbox"));
        let found = find_all(r).unwrap();
        let rows: Vec<(String, String, Option<u32>)> = found
            .mailboxes
            .iter()
            .map(|m| (m.path.join("/"), m.label_path.join("/"), m.part))
            .collect();
        let row = |p: &str, l: &str, n: Option<u32>| (p.to_string(), l.to_string(), n);
        assert_eq!(
            rows,
            [
                row("Inbox", "Inbox", None),
                row("Inbox 2", "Inbox", Some(2)),
                row("Inbox 3", "Inbox", Some(3)),
                row("Inbox/Clients", "Inbox/Clients", None),
                row("Inbox/Clients 2", "Inbox/Clients", Some(2)),
                // A number with no first part beside it is just a name.
                row("Inbox/Travel 2024", "Inbox/Travel 2024", None),
            ]
        );
        assert_eq!(found.still_exporting, 1);
        assert_eq!(found.beside, None);
    }

    #[test]
    fn a_part_without_its_first_part_keeps_its_name() {
        let root = tempfile::tempdir().unwrap();
        mailbox(&root.path().join("Inbox 2.mbox"));
        let found = find_all(root.path()).unwrap();
        assert_eq!(found.mailboxes[0].label_path, ["Inbox 2"]);
        assert_eq!(found.mailboxes[0].part, None);
    }

    #[test]
    fn a_single_pick_counts_the_exports_beside_it() {
        let root = tempfile::tempdir().unwrap();
        let r = root.path();
        mailbox(&r.join("Inbox.mbox"));
        mailbox(&r.join("Inbox 2.mbox"));
        mailbox(&r.join("Receipts.mbox"));
        mailbox(&r.join("Travel.partial.mbox"));
        std::fs::write(r.join("notes.txt"), "").unwrap();
        let found = find_all(&r.join("Inbox.mbox")).unwrap();
        assert_eq!(paths(&found.mailboxes), ["Inbox"]);
        assert_eq!(found.beside, Some((r.to_path_buf(), 2)));

        let alone = tempfile::tempdir().unwrap();
        mailbox(&alone.path().join("Inbox.mbox"));
        assert_eq!(
            find_all(&alone.path().join("Inbox.mbox")).unwrap().beside,
            None
        );
    }

    #[test]
    fn only_an_export_still_running_is_not_an_error() {
        let root = tempfile::tempdir().unwrap();
        mailbox(&root.path().join("Inbox.partial.mbox"));
        let found = find_all(root.path()).unwrap();
        assert!(found.mailboxes.is_empty());
        assert_eq!(found.still_exporting, 1);
    }

    #[test]
    fn only_an_ordinary_folder_beside_a_pick_is_opened_up() {
        let root = tempfile::tempdir().unwrap();
        let folder = root.path().join("Export");
        std::fs::create_dir(&folder).unwrap();
        assert!(may_open_beside(&folder));
        assert!(!may_open_beside(Path::new("/")));
        assert!(!may_open_beside(&root.path().join("gone")));
        // A link to the whole disk, as `/Volumes/Macintosh HD` is.
        #[cfg(unix)]
        {
            let disk = root.path().join("Disk");
            std::os::unix::fs::symlink("/", &disk).unwrap();
            assert!(!may_open_beside(&disk));
        }
        // A mounted volume's top.
        #[cfg(target_os = "macos")]
        assert!(!may_open_beside(Path::new("/dev")));
    }

    #[test]
    fn a_mailbox_still_being_exported_cant_be_picked_on_its_own() {
        let root = tempfile::tempdir().unwrap();
        let folder = root.path().join("Inbox.partial.mbox");
        mailbox(&folder);
        let refused = find_all(&folder).unwrap_err();
        assert!(refused.to_string().contains("still exporting"), "{refused}");
        let file = root.path().join("Sent.partial.mbox");
        std::fs::write(&file, "From a@x.example Mon Jan  1 00:00:00 2024\n\nHi\n").unwrap();
        assert!(find_all(&file).is_err());
    }

    #[test]
    fn names_with_characters_of_several_bytes_are_read() {
        let root = tempfile::tempdir().unwrap();
        let r = root.path();
        mailbox(&r.join("Inbox").join("news÷updates.mbox"));
        mailbox(&r.join("Inbox").join("café 2.mbox"));
        mailbox(&r.join("Inbox").join("café.mbox"));
        mailbox(&r.join("Inbox").join("日本語.mbox"));
        mailbox(&r.join("Inbox.mbox"));
        mailbox(&r.join("Reçus.partial.mbox"));
        let found = find_all(r).unwrap();
        assert_eq!(
            paths(&found.mailboxes),
            [
                "Inbox",
                "Inbox/café",
                "Inbox/café 2",
                "Inbox/news÷updates",
                "Inbox/日本語"
            ]
        );
        assert_eq!(found.mailboxes[2].label_path, ["Inbox", "café"]);
        // Mail's `÷` for a `/` in the name is put back.
        assert_eq!(found.mailboxes[3].label_path, ["Inbox", "news/updates"]);
        assert_eq!(found.still_exporting, 1);
        let picked = find_all(&r.join("Inbox.mbox")).unwrap();
        assert_eq!(picked.beside, None);
    }

    #[test]
    fn a_folder_with_no_mailboxes_says_so() {
        let root = tempfile::tempdir().unwrap();
        std::fs::write(root.path().join("photo.jpg"), "").unwrap();
        assert!(matches!(find(root.path()), Err(CoreError::Invalid(_))));
    }
}
