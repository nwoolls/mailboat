//! Reading an mbox file: one file holding many emails, each starting on a
//! "From " line (the "From_ line"). Apple Mail's Export Mailbox writes one
//! per mailbox. A file can be gigabytes, so it is read as a stream and only
//! one email is held in memory at a time.
//!
//! An email starts at a line beginning `From ` that opens the file or
//! follows an empty line. Inside an email, a line that began with `From `
//! was written as `>From ` (and `>From ` as `>>From `, the "mboxrd" rule);
//! reading takes one `>` off such lines. Under the older "mboxo" rule only
//! `From ` was escaped, so a line that really began `>From ` loses its `>`:
//! a one-character change in rare quoted text, which every reader of these
//! files accepts.

use std::fs::File;
use std::io::{BufRead, BufReader, Read, Seek, SeekFrom};
use std::path::Path;

use aws_lc_rs::digest;

use crate::error::{CoreError, Result};

/// Where one email lies in its mbox file: the bytes after its From_ line,
/// up to (not including) the empty line before the next one.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct Span {
    pub offset: u64,
    pub len: u64,
}

/// One email found by [`scan`]: where it is, and a fingerprint of its
/// bytes that tells the same email apart from any other.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Found {
    pub span: Span,
    pub digest: [u8; 32],
}

fn io_error(path: &Path, e: std::io::Error) -> CoreError {
    CoreError::Other(format!("reading {}: {e}", file_name(path)))
}

/// The file's name alone, for messages (a full path can hold a user name).
pub(crate) fn file_name(path: &Path) -> String {
    path.file_name()
        .map(|n| n.to_string_lossy().into_owned())
        .unwrap_or_default()
}

/// Every email in the file, in order, with a fingerprint of each when
/// `fingerprint` is set (it reads every byte through SHA-256, so counting
/// alone leaves it off). `progress` hears the bytes read so far.
pub fn scan(path: &Path, fingerprint: bool, mut progress: impl FnMut(u64)) -> Result<Vec<Found>> {
    let file = File::open(path).map_err(|e| io_error(path, e))?;
    let mut reader = BufReader::with_capacity(1 << 20, file);
    let mut found = Vec::new();
    let mut line = Vec::with_capacity(256);
    let mut pos: u64 = 0;
    // The email being read: where it starts, and its bytes so far up to the
    // last line that wasn't empty (a trailing empty line belongs to the
    // separator, not the email).
    let mut current: Option<(u64, digest::Context)> = None;
    let mut content_end: u64 = 0;
    // Empty lines seen since the last non-empty line, not yet known to be
    // part of the email; fed to the fingerprint when more text follows.
    let mut pending_blank: Vec<u8> = Vec::new();
    let mut previous_blank = true;
    let mut last_report = 0u64;
    loop {
        line.clear();
        let read = reader
            .read_until(b'\n', &mut line)
            .map_err(|e| io_error(path, e))?;
        if read == 0 {
            break;
        }
        pos += read as u64;
        if pos - last_report >= 8 << 20 {
            last_report = pos;
            progress(pos);
        }
        if previous_blank && line.starts_with(b"From ") {
            if let Some((offset, ctx)) = current.take() {
                found.push(finish(offset, content_end, ctx));
            }
            current = Some((pos, digest::Context::new(&digest::SHA256)));
            content_end = pos;
            pending_blank.clear();
            previous_blank = false;
            continue;
        }
        let blank = is_blank(&line);
        if let Some((_, ctx)) = current.as_mut() {
            if blank {
                pending_blank.extend_from_slice(&line);
            } else {
                if fingerprint {
                    ctx.update(&pending_blank);
                    ctx.update(&line);
                }
                pending_blank.clear();
                content_end = pos;
            }
        }
        previous_blank = blank;
    }
    if let Some((offset, ctx)) = current.take() {
        found.push(finish(offset, content_end, ctx));
    }
    progress(pos);
    Ok(found)
}

fn finish(offset: u64, end: u64, ctx: digest::Context) -> Found {
    let mut digest = [0u8; 32];
    digest.copy_from_slice(ctx.finish().as_ref());
    Found {
        span: Span {
            offset,
            len: end.saturating_sub(offset),
        },
        digest,
    }
}

fn is_blank(line: &[u8]) -> bool {
    line == b"\n" || line == b"\r\n"
}

/// The email at `span`, as Gmail should receive it: with one `>` taken off
/// each line that begins `>From ` (or `>>From `, and so on). Fails when the
/// file is shorter than the span (it changed since it was scanned).
pub fn read(path: &Path, span: Span) -> Result<Vec<u8>> {
    let mut file = File::open(path).map_err(|e| io_error(path, e))?;
    file.seek(SeekFrom::Start(span.offset))
        .map_err(|e| io_error(path, e))?;
    let len = usize::try_from(span.len)
        .map_err(|_| CoreError::Invalid("email too large to read".into()))?;
    let mut raw = vec![0u8; len];
    file.read_exact(&mut raw).map_err(|e| io_error(path, e))?;
    Ok(unescape(&raw))
}

/// The first part of the email at `span` (its headers, usually), at most
/// `max` bytes, unescaped like [`read`].
pub fn read_start(path: &Path, span: Span, max: u64) -> Result<Vec<u8>> {
    read(
        path,
        Span {
            offset: span.offset,
            len: span.len.min(max),
        },
    )
}

fn unescape(raw: &[u8]) -> Vec<u8> {
    let mut out = Vec::with_capacity(raw.len());
    for line in raw.split_inclusive(|&b| b == b'\n') {
        let quotes = line.iter().take_while(|&&b| b == b'>').count();
        if quotes > 0 && line[quotes..].starts_with(b"From ") {
            out.extend_from_slice(&line[1..]);
        } else {
            out.extend_from_slice(line);
        }
    }
    out
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::io::Write;

    fn write(content: &str) -> tempfile::NamedTempFile {
        let mut f = tempfile::NamedTempFile::new().unwrap();
        f.write_all(content.as_bytes()).unwrap();
        f
    }

    const TWO: &str = "From maya@x.example Mon Jan  1 00:00:00 2024\n\
Subject: First\n\
\n\
Hello\n\
>From the start\n\
\n\
From jordan@x.example Tue Jan  2 00:00:00 2024\n\
Subject: Second\n\
\n\
Body\n\
\n\
\n";

    #[test]
    fn finds_each_email_and_reads_it_unescaped() {
        let f = write(TWO);
        let found = scan(f.path(), true, |_| {}).unwrap();
        assert_eq!(found.len(), 2);
        let first = read(f.path(), found[0].span).unwrap();
        assert_eq!(
            String::from_utf8(first).unwrap(),
            "Subject: First\n\nHello\nFrom the start\n"
        );
        let second = read(f.path(), found[1].span).unwrap();
        assert_eq!(
            String::from_utf8(second).unwrap(),
            "Subject: Second\n\nBody\n"
        );
        assert_ne!(found[0].digest, found[1].digest);
    }

    #[test]
    fn a_from_line_inside_a_paragraph_is_not_a_new_email() {
        let f = write(
            "From a@x.example Mon Jan  1 00:00:00 2024\nSubject: One\n\nText\nFrom here on it continues\n",
        );
        let found = scan(f.path(), false, |_| {}).unwrap();
        assert_eq!(found.len(), 1);
    }

    #[test]
    fn the_same_email_has_the_same_fingerprint_wherever_it_is() {
        let a = write(TWO);
        let b = write(&format!(
            "From x@x.example Wed Jan  3 00:00:00 2024\nSubject: Other\n\nX\n\n{TWO}"
        ));
        let fa = scan(a.path(), true, |_| {}).unwrap();
        let fb = scan(b.path(), true, |_| {}).unwrap();
        assert_eq!(fa[0].digest, fb[1].digest);
        assert_eq!(fa[1].digest, fb[2].digest);
    }

    #[test]
    fn crlf_files_and_a_missing_final_newline_work() {
        let f = write("From a@x.example Mon Jan  1 00:00:00 2024\r\nSubject: One\r\n\r\nText");
        let found = scan(f.path(), false, |_| {}).unwrap();
        assert_eq!(found.len(), 1);
        assert_eq!(
            read(f.path(), found[0].span).unwrap(),
            b"Subject: One\r\n\r\nText"
        );
    }

    #[test]
    fn an_empty_file_has_no_emails() {
        let f = write("");
        assert!(scan(f.path(), true, |_| {}).unwrap().is_empty());
    }

    #[test]
    fn a_file_that_shrank_since_the_scan_fails_to_read() {
        let f = write(TWO);
        let found = scan(f.path(), false, |_| {}).unwrap();
        f.as_file().set_len(10).unwrap();
        assert!(read(f.path(), found[1].span).is_err());
    }
}
