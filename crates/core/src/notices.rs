//! The third-party notices that release builds bundle
//! (`THIRD-PARTY-NOTICES.txt`, written by `scripts/make-notices.ts`), read
//! for Settings → General → About → Open-source licenses.
//!
//! The file is plain text for people, laid out by `noticesText` in
//! `scripts/notices.ts`: a header, then one group per distinct license text,
//! each a line of `=`, the packages that come with the text, a line of `-`,
//! and the text. A package offering several licenses is listed in several
//! groups. This module turns that back into packages and texts. A change to
//! the layout there needs one here: `scripts/notices.test.ts` checks the
//! fixture the tests below read (`tests/fixtures/notices/`) against what
//! `noticesText` writes, so the two can't drift apart unnoticed.
//!
//! A build without the overlay (`bun tauri dev`) has no file: `read` gives
//! `None`, and the app says so.

use std::path::Path;

use serde::Serialize;
use specta::Type;

use crate::error::{CoreError, Result};

/// The file's name, in the app's resources.
pub const FILE_NAME: &str = "THIRD-PARTY-NOTICES.txt";

/// A group's opening line, and the line between its packages and its text.
const RULE: &str = "==============================================================================";
const THIN: &str = "------------------------------------------------------------------------------";

/// The notices, ready to show.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct Notices {
    /// The file's first line (`Third-party notices for … (target)`).
    pub title: String,
    /// The paragraph under it, about the app's own license and the layout.
    pub intro: String,
    /// Every package, once, by name then version.
    pub packages: Vec<NoticePackage>,
    /// Each distinct license text, once; packages point into this list.
    pub texts: Vec<String>,
}

/// What a listed package is: a Rust crate, a JavaScript package, or a
/// prebuilt library (`Library`: a file a bundler adds that no lockfile
/// lists, such as Tauri's GStreamer plugin in the Linux packages;
/// `scripts/tauriBundled.ts`).
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Type)]
#[serde(rename_all = "lowercase")]
pub enum PackageKind {
    Rust,
    JavaScript,
    Library,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct NoticePackage {
    pub name: String,
    pub version: String,
    pub kind: PackageKind,
    /// The license its manifest declares, as written (an SPDX expression, as a rule).
    pub license: String,
    pub repository: Option<String>,
    /// For a package with no license file of its own: whose standard text
    /// stands in, and who holds the copyright.
    pub note: Option<String>,
    /// Its license texts, as indexes into `Notices::texts`, in file order.
    pub texts: Vec<u32>,
}

/// The notices in `dir` (the app's resource folder), or `None` when the
/// build doesn't include them.
pub fn read(dir: &Path) -> Result<Option<Notices>> {
    let path = dir.join(FILE_NAME);
    match std::fs::read_to_string(&path) {
        Ok(text) => parse(&text).map(Some),
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => Ok(None),
        Err(e) => Err(CoreError::Other(e.to_string())),
    }
}

/// The sheet puts "Couldn’t read the license list:" before the message.
fn invalid(what: &str) -> CoreError {
    CoreError::Other(format!("it isn’t laid out as expected ({what})"))
}

/// The notices in the text of a notices file.
pub fn parse(file: &str) -> Result<Notices> {
    let file = file.replace("\r\n", "\n");
    let separator = format!("\n\n{RULE}\n");
    // `noticesText` refuses a license text holding this line, so each one
    // starts a group.
    let mut sections = file.split(separator.as_str());
    let head = sections.next().unwrap_or_default();
    let (title, intro) = head.split_once("\n\n").unwrap_or((head, ""));
    if !title.starts_with("Third-party notices for ") {
        return Err(invalid("no title line"));
    }

    let mut packages: Vec<NoticePackage> = Vec::new();
    let mut texts = Vec::new();
    for section in sections {
        let (list, text) = section
            .split_once(&format!("\n{THIN}\n"))
            .ok_or_else(|| invalid("a group has no license text"))?;
        let index = u32::try_from(texts.len()).map_err(|_| invalid("too many texts"))?;
        let text = text.trim_end();
        if text.trim().is_empty() {
            return Err(invalid("a group's license text is empty"));
        }
        texts.push(text.to_string());

        let mut current: Option<usize> = None;
        for line in list.lines() {
            if let Some(detail) = line.strip_prefix("    ") {
                let at = current.ok_or_else(|| invalid("a detail line before any package"))?;
                let p = &mut packages[at];
                if detail.starts_with("No license file in the package") {
                    p.note.get_or_insert_with(|| detail.to_string());
                } else {
                    p.repository.get_or_insert_with(|| detail.to_string());
                }
            } else if let Some(entry) = line.strip_prefix("  ") {
                let p = package_line(entry).ok_or_else(|| invalid("a package line"))?;
                let at = match packages
                    .iter()
                    .position(|q| q.name == p.name && q.version == p.version && q.kind == p.kind)
                {
                    Some(at) => at,
                    None => {
                        packages.push(p);
                        packages.len() - 1
                    }
                };
                if !packages[at].texts.contains(&index) {
                    packages[at].texts.push(index);
                }
                current = Some(at);
            } else {
                return Err(invalid("a line outside any package"));
            }
        }
        if current.is_none() {
            return Err(invalid("a text without packages"));
        }
    }
    if packages.is_empty() {
        return Err(invalid("no packages"));
    }
    packages.sort_by(|a, b| {
        a.name
            .to_lowercase()
            .cmp(&b.name.to_lowercase())
            .then_with(|| a.version.cmp(&b.version))
    });
    Ok(Notices {
        title: title.to_string(),
        intro: intro.split_whitespace().collect::<Vec<_>>().join(" "),
        packages,
        texts,
    })
}

/// `name version (kind), license: expression`, as `noticesText` writes it.
fn package_line(line: &str) -> Option<NoticePackage> {
    let (left, license) = line.split_once("), license: ")?;
    let (name, rest) = left.split_once(' ')?;
    let (version, kind) = rest.split_once(" (")?;
    let kind = match kind {
        "Rust crate" => PackageKind::Rust,
        "JavaScript package" => PackageKind::JavaScript,
        "Prebuilt library" => PackageKind::Library,
        _ => return None,
    };
    if name.is_empty() || version.is_empty() || license.is_empty() {
        return None;
    }
    Some(NoticePackage {
        name: name.to_string(),
        version: version.to_string(),
        kind,
        license: license.to_string(),
        repository: None,
        note: None,
        texts: Vec::new(),
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    const FIXTURE: &str = include_str!("../tests/fixtures/notices/THIRD-PARTY-NOTICES.txt");

    #[test]
    fn reads_packages_and_texts_from_the_fixture() {
        let n = parse(FIXTURE).unwrap();
        assert_eq!(
            n.title,
            "Third-party notices for App 1.2.3 (aarch64-apple-darwin)"
        );
        assert!(n.intro.starts_with("App is free software"));
        assert!(!n.intro.contains('\n'));
        let names: Vec<_> = n.packages.iter().map(|p| p.name.as_str()).collect();
        assert_eq!(
            names,
            [
                "@example/icons",
                "alpha-crate",
                "beta-crate",
                "gamma-crate",
                "zeta-js"
            ]
        );
        // One text per group, in file order; nothing lost around the edges.
        assert_eq!(n.texts.len(), 5);
        assert!(n.texts.iter().all(|t| t == t.trim()));
    }

    #[test]
    fn a_package_under_several_texts_is_listed_once_with_each() {
        let n = parse(FIXTURE).unwrap();
        let alpha = n.packages.iter().find(|p| p.name == "alpha-crate").unwrap();
        assert_eq!(alpha.kind, PackageKind::Rust);
        assert_eq!(alpha.version, "0.4.1");
        assert_eq!(alpha.license, "MIT OR Apache-2.0");
        assert_eq!(
            alpha.repository.as_deref(),
            Some("https://example.com/alpha")
        );
        assert_eq!(alpha.texts.len(), 2);
        assert!(n.texts[alpha.texts[0] as usize].starts_with("MIT License"));
        assert!(n.texts[alpha.texts[1] as usize].contains("Apache License"));
    }

    #[test]
    fn keeps_the_note_of_a_package_without_a_license_file() {
        let n = parse(FIXTURE).unwrap();
        let zeta = n.packages.iter().find(|p| p.name == "zeta-js").unwrap();
        assert_eq!(zeta.kind, PackageKind::JavaScript);
        assert_eq!(zeta.repository, None);
        assert!(zeta
            .note
            .as_deref()
            .unwrap()
            .starts_with("No license file in the package"));
    }

    #[test]
    fn a_text_may_hold_a_line_of_dashes() {
        let n = parse(FIXTURE).unwrap();
        let beta = n.packages.iter().find(|p| p.name == "beta-crate").unwrap();
        let text = &n.texts[beta.texts[0] as usize];
        assert!(text.contains(&format!("\n{THIN}\n")), "{text}");
    }

    #[test]
    fn a_text_may_hold_a_shorter_line_of_equals() {
        let n = parse(FIXTURE).unwrap();
        let gamma = n.packages.iter().find(|p| p.name == "gamma-crate").unwrap();
        assert_eq!(gamma.texts.len(), 1);
        let text = &n.texts[gamma.texts[0] as usize];
        assert!(
            text.contains(&format!("\n\n{}\n", "=".repeat(40))),
            "{text}"
        );
        assert!(text.ends_with("The rest of the text."), "{text}");
    }

    #[test]
    fn a_package_without_a_declared_license_reads_see_below() {
        let n = parse(FIXTURE).unwrap();
        let gamma = n.packages.iter().find(|p| p.name == "gamma-crate").unwrap();
        assert_eq!(gamma.license, "see below");
    }

    #[test]
    fn windows_line_endings_read_the_same() {
        let crlf = FIXTURE.replace('\n', "\r\n");
        assert_eq!(parse(&crlf).unwrap(), parse(FIXTURE).unwrap());
    }

    /// The Linux notices list Tauri's GStreamer plugin as a prebuilt
    /// library; a kind the reader didn't know made the whole list fail.
    #[test]
    fn reads_a_prebuilt_library() {
        let file = format!(
            "Third-party notices for X 1 (t)\n\nIntro\n\n{RULE}\n  gst-plugin-tauri 0.0.2 (Prebuilt library), license: MIT OR Apache-2.0\n    https://github.com/tauri-apps/tauri-gstreamer-plugin\n{THIN}\nMIT License\n"
        );
        let notices = parse(&file).unwrap();
        assert_eq!(notices.packages.len(), 1);
        assert_eq!(notices.packages[0].kind, PackageKind::Library);
        assert_eq!(notices.packages[0].name, "gst-plugin-tauri");
        assert_eq!(notices.packages[0].license, "MIT OR Apache-2.0");
    }

    #[test]
    fn refuses_a_file_laid_out_otherwise() {
        assert!(parse("").is_err());
        assert!(parse("Some other file\n\nwith text").is_err());
        let no_text = format!("Third-party notices for X 1 (t)\n\nIntro\n\n{RULE}\n  a 1 (Rust crate), license: MIT\n");
        assert!(parse(&no_text).is_err());
        let bad_line = format!(
            "Third-party notices for X 1 (t)\n\nIntro\n\n{RULE}\n  a 1 (Go module), license: MIT\n{THIN}\nText\n"
        );
        assert!(parse(&bad_line).is_err());
        let no_packages =
            format!("Third-party notices for X 1 (t)\n\nIntro\n\n{RULE}\n{THIN}\nText\n");
        assert!(parse(&no_packages).is_err());
        // Cut off right after the line under the packages.
        let cut = format!(
            "Third-party notices for X 1 (t)\n\nIntro\n\n{RULE}\n  a 1 (Rust crate), license: MIT\n{THIN}\n"
        );
        assert!(parse(&cut).is_err());
    }

    /// A real build's file: `NOTICES=<path> cargo test -p mail-core --lib
    /// notices::tests::reads_a_real_file -- --ignored --nocapture`, after
    /// `bun scripts/make-notices.ts --target <triple> --out <path>`.
    #[test]
    #[ignore = "needs a notices file made by scripts/make-notices.ts"]
    fn reads_a_real_file() {
        let path = std::env::var("NOTICES").expect("NOTICES=<path to a notices file>");
        let text = std::fs::read_to_string(path).unwrap();
        let n = parse(&text).unwrap();
        let groups = text.lines().filter(|l| *l == RULE).count();
        assert_eq!(n.texts.len(), groups);
        assert!(n.packages.iter().all(|p| !p.texts.is_empty()));
        println!("{} packages, {} texts", n.packages.len(), n.texts.len());
    }

    #[test]
    fn read_gives_none_without_the_file_and_the_notices_with_it() {
        let dir = tempfile::tempdir().unwrap();
        assert_eq!(read(dir.path()).unwrap(), None);
        std::fs::write(dir.path().join(FILE_NAME), FIXTURE).unwrap();
        assert_eq!(read(dir.path()).unwrap(), Some(parse(FIXTURE).unwrap()));
    }
}
