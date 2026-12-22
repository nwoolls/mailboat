//! A made-up Apple Mail export for demo mode's Import Mail…, so the import
//! can be shown without anyone's real mail or folders: Choose… in demo mode
//! picks this instead of opening the folder panel.
//!
//! It is laid out as Apple Mail's Export Mailbox writes one with "Export all
//! subfolders": `Studio archive.mbox` holding its `mbox` file, with
//! `Clients.mbox` and `Receipts.mbox` inside it (`import::export`).

use std::fmt::Write as _;
use std::path::{Path, PathBuf};

use crate::error::{CoreError, Result};

/// The export's mailboxes: name, then each email's sender and subject.
const MAILBOXES: [(&str, &[(&str, &str)]); 3] = [
    (
        "Studio archive",
        &[
            (
                "Maya Chen <maya@chen.example>",
                "Moodboard for the spring shoot",
            ),
            (
                "Jordan Park <jordan@park.example>",
                "Notes from Tuesday's review",
            ),
            (
                "Priya Raman <priya@raman.example>",
                "Studio calendar for March",
            ),
            ("Lena Hoff <lena@fernhill.example>", "Paper samples arrived"),
            ("Sam Ortiz <sam@ortiz.example>", "Printer quote, revised"),
            ("Maya Chen <maya@chen.example>", "Type pairing ideas"),
            (
                "Tomás Silva <tomas@silva.example>",
                "Photos from the workshop",
            ),
            (
                "Jordan Park <jordan@park.example>",
                "Onboarding flow, first pass",
            ),
            (
                "Priya Raman <priya@raman.example>",
                "Quarterly planning agenda",
            ),
            ("Mei Tanaka <mei@tanaka.example>", "Color proofs, round two"),
            ("Omar Haddad <omar@haddad.example>", "Website copy edits"),
            ("Maya Chen <maya@chen.example>", "Lisbon trip, early ideas"),
            ("Sam Ortiz <sam@ortiz.example>", "Binding options"),
            (
                "Lena Hoff <lena@fernhill.example>",
                "Stamp for the paper bags",
            ),
            (
                "Jordan Park <jordan@park.example>",
                "Icons for the help pages",
            ),
            (
                "Priya Raman <priya@raman.example>",
                "Studio move: what to pack",
            ),
        ],
    ),
    (
        "Clients",
        &[
            (
                "Lena Hoff <lena@fernhill.example>",
                "Fernhill rebrand: kickoff",
            ),
            (
                "Lena Hoff <lena@fernhill.example>",
                "Fernhill: logo directions",
            ),
            (
                "Omar Haddad <omar@haddad.example>",
                "Brightside: brochure brief",
            ),
            ("Mei Tanaka <mei@tanaka.example>", "Tern Air: menu cards"),
            (
                "Lena Hoff <lena@fernhill.example>",
                "Fernhill: signed estimate",
            ),
            (
                "Omar Haddad <omar@haddad.example>",
                "Brightside: second draft",
            ),
            (
                "Mei Tanaka <mei@tanaka.example>",
                "Tern Air: printer proofs",
            ),
            ("Lena Hoff <lena@fernhill.example>", "Fernhill: launch date"),
            (
                "Omar Haddad <omar@haddad.example>",
                "Brightside: final files",
            ),
            ("Mei Tanaka <mei@tanaka.example>", "Tern Air: thank you!"),
        ],
    ),
    (
        "Receipts",
        &[
            (
                "Paperleaf <orders@paperleaf.example>",
                "Your Paperleaf order",
            ),
            (
                "Paperleaf <orders@paperleaf.example>",
                "Your order has shipped",
            ),
            (
                "Harbor Print <hello@harborprint.example>",
                "Receipt for your proofs",
            ),
            (
                "Tern Air <bookings@ternair.example>",
                "Your booking receipt",
            ),
            (
                "Harbor Print <hello@harborprint.example>",
                "Receipt for your order",
            ),
            (
                "Paperleaf <orders@paperleaf.example>",
                "Your Paperleaf order",
            ),
            (
                "Studio Rent <rent@studiorent.example>",
                "March rent received",
            ),
            (
                "Studio Rent <rent@studiorent.example>",
                "April rent received",
            ),
        ],
    ),
];

const DAYS: [&str; 7] = ["Mon", "Tue", "Wed", "Thu", "Fri", "Sat", "Sun"];

/// Writes the export into `dir` (emptied first) and returns the path of its
/// top `.mbox` folder, the one to choose.
pub fn write_export(dir: &Path) -> Result<PathBuf> {
    let io = |e: std::io::Error| CoreError::Invalid(format!("demo export: {e}"));
    if dir.exists() {
        std::fs::remove_dir_all(dir).map_err(io)?;
    }
    let top = dir.join(format!("{}.mbox", MAILBOXES[0].0));
    let mut n = 0usize;
    for (i, (name, emails)) in MAILBOXES.iter().enumerate() {
        let folder = if i == 0 {
            top.clone()
        } else {
            top.join(format!("{name}.mbox"))
        };
        std::fs::create_dir_all(&folder).map_err(io)?;
        let mut text = String::new();
        for (from, subject) in emails.iter() {
            n += 1;
            // Spread over 2023, a few days apart, at made-up times.
            let day = 1 + (n * 7) % 28;
            let month = 1 + (n * 5) % 12;
            let hour = 8 + n % 10;
            let weekday = DAYS[n % 7];
            let address = from
                .split('<')
                .nth(1)
                .and_then(|a| a.strip_suffix('>'))
                .unwrap_or(from);
            let _ = write!(
                text,
                "From {address} {weekday} Jan  1 00:00:00 2023\n\
                 From: {from}\n\
                 To: Alex Rivera <alex@rivera.example>\n\
                 Subject: {subject}\n\
                 Date: {weekday}, {day:02} {} 2023 {hour:02}:15:00 +0000\n\
                 Message-ID: <demo-export-{n}@rivera.example>\n\
                 MIME-Version: 1.0\n\
                 Content-Type: text/plain; charset=utf-8\n\
                 \n\
                 {subject}: here it is, as we said.\n\
                 \n\
                 Talk soon.\n\
                 \n",
                MONTHS[month - 1],
            );
        }
        std::fs::write(folder.join("mbox"), text).map_err(io)?;
        std::fs::write(folder.join("table_of_contents"), b"").map_err(io)?;
    }
    Ok(top)
}

const MONTHS: [&str; 12] = [
    "Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec",
];

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn the_import_reads_its_three_mailboxes() {
        let dir = tempfile::tempdir().unwrap();
        let top = write_export(&dir.path().join("export")).unwrap();
        let preview = crate::import::preview(&top).unwrap();
        let found: Vec<(Vec<String>, u32)> = preview
            .mailboxes
            .iter()
            .map(|m| (m.path.clone(), m.emails))
            .collect();
        assert_eq!(
            found,
            vec![
                (vec!["Studio archive".to_string()], 16),
                (
                    vec!["Studio archive".to_string(), "Clients".to_string()],
                    10
                ),
                (
                    vec!["Studio archive".to_string(), "Receipts".to_string()],
                    8
                ),
            ]
        );
        // Written again, it starts over rather than adding to the last one.
        write_export(&dir.path().join("export")).unwrap();
        assert_eq!(crate::import::preview(&top).unwrap().mailboxes.len(), 3);
    }
}
