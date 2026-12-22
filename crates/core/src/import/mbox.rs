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
use std::io::{BufRead, BufReader, Read, Seek, SeekFrom, Write};
use std::path::Path;

use aws_lc_rs::digest;

use crate::error::{CoreError, Result};

/// Where one email lies in its mbox file: the bytes after its From_ line,
/// up to (not including) the empty line that separates it from the next
/// one (or ends the file).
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
/// alone leaves it off). `progress` hears the bytes read so far, every MiB
/// and at the end, and stops the scan (`CoreError::Cancelled`) by answering
/// false.
///
/// The separator is one empty line: an email's own trailing empty lines,
/// past the one before the next From_ line, stay part of it.
pub fn scan(
    path: &Path,
    fingerprint: bool,
    mut progress: impl FnMut(u64) -> bool,
) -> Result<Vec<Found>> {
    let file = File::open(path).map_err(|e| io_error(path, e))?;
    let mut reader = BufReader::with_capacity(1 << 20, file);
    let mut found = Vec::new();
    let mut line = Vec::with_capacity(256);
    let mut pos: u64 = 0;
    // The email being read: where it starts and its fingerprint so far.
    let mut current: Option<(u64, digest::Context)> = None;
    // Its last line, not yet fingerprinted: if a From_ line follows, it's
    // the separator and not part of the email. `held_start` is where it
    // begins.
    let mut held: Vec<u8> = Vec::with_capacity(256);
    let mut held_start: u64 = 0;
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
        let line_start = pos;
        pos += read as u64;
        if pos - last_report >= 1 << 20 {
            last_report = pos;
            if !progress(pos) {
                return Err(CoreError::Cancelled);
            }
        }
        if previous_blank && line.starts_with(b"From ") {
            if let Some((offset, ctx)) = current.take() {
                // `held` is the empty line before this one: the separator.
                found.push(finish(offset, held_start, ctx));
            }
            current = Some((pos, digest::Context::new(&digest::SHA256)));
            held.clear();
            held_start = pos;
            previous_blank = false;
            continue;
        }
        previous_blank = is_blank(&line);
        if let Some((_, ctx)) = current.as_mut() {
            if fingerprint {
                ctx.update(&held);
            }
            std::mem::swap(&mut held, &mut line);
            held_start = line_start;
        }
    }
    if let Some((offset, mut ctx)) = current.take() {
        // A last empty line ends the file the way a separator would.
        let end = if is_blank(&held) {
            held_start
        } else {
            if fingerprint {
                ctx.update(&held);
            }
            pos
        };
        found.push(finish(offset, end, ctx));
    }
    if !progress(pos) {
        return Err(CoreError::Cancelled);
    }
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
    Ok(unescape(&read_raw(path, span)?))
}

/// [`read`], checking first that the bytes are the ones [`scan`]
/// fingerprinted: a file replaced or changed since (another export moved
/// into its place) fails rather than giving another email.
pub fn read_checked(path: &Path, span: Span, fingerprint: &[u8]) -> Result<Vec<u8>> {
    let raw = read_raw(path, span)?;
    if digest::digest(&digest::SHA256, &raw).as_ref() != fingerprint {
        return Err(CoreError::Invalid(format!(
            "{} changed since it was read",
            file_name(path)
        )));
    }
    Ok(unescape(&raw))
}

/// Checks that the bytes at `span` are the ones [`scan`] fingerprinted,
/// reading them a piece at a time (an email can be larger than Gmail
/// takes).
pub fn check(path: &Path, span: Span, fingerprint: &[u8]) -> Result<()> {
    let mut file = File::open(path).map_err(|e| io_error(path, e))?;
    file.seek(SeekFrom::Start(span.offset))
        .map_err(|e| io_error(path, e))?;
    let mut ctx = digest::Context::new(&digest::SHA256);
    let mut left = span.len;
    let mut buf = vec![0u8; 1 << 20];
    while left > 0 {
        let want = buf.len().min(usize::try_from(left).unwrap_or(usize::MAX));
        file.read_exact(&mut buf[..want])
            .map_err(|e| io_error(path, e))?;
        ctx.update(&buf[..want]);
        left -= want as u64;
    }
    if ctx.finish().as_ref() != fingerprint {
        return Err(CoreError::Invalid(format!(
            "{} changed since it was read",
            file_name(path)
        )));
    }
    Ok(())
}

/// Writes the email at `span` to `out`, unescaped like [`read`], a line at
/// a time, so an email of any size takes little memory. Fails, having
/// written some or all of it, if the bytes don't match `fingerprint`: the
/// caller throws away what was written.
pub fn copy_checked(
    path: &Path,
    span: Span,
    fingerprint: &[u8],
    out: &mut impl Write,
) -> Result<()> {
    let mut file = File::open(path).map_err(|e| io_error(path, e))?;
    file.seek(SeekFrom::Start(span.offset))
        .map_err(|e| io_error(path, e))?;
    let mut reader = BufReader::with_capacity(1 << 20, file.take(span.len));
    let mut ctx = digest::Context::new(&digest::SHA256);
    let mut line = Vec::new();
    let mut read = 0u64;
    loop {
        line.clear();
        let n = reader
            .read_until(b'\n', &mut line)
            .map_err(|e| io_error(path, e))?;
        if n == 0 {
            break;
        }
        read += n as u64;
        ctx.update(&line);
        out.write_all(&unescape(&line))
            .map_err(|e| CoreError::Other(format!("could not write the email: {e}")))?;
    }
    if read != span.len || ctx.finish().as_ref() != fingerprint {
        return Err(CoreError::Invalid(format!(
            "{} changed since it was read",
            file_name(path)
        )));
    }
    Ok(())
}

fn read_raw(path: &Path, span: Span) -> Result<Vec<u8>> {
    let mut file = File::open(path).map_err(|e| io_error(path, e))?;
    file.seek(SeekFrom::Start(span.offset))
        .map_err(|e| io_error(path, e))?;
    let len = usize::try_from(span.len)
        .map_err(|_| CoreError::Invalid("email too large to read".into()))?;
    let mut raw = vec![0u8; len];
    file.read_exact(&mut raw).map_err(|e| io_error(path, e))?;
    Ok(raw)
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
        let found = scan(f.path(), true, |_| true).unwrap();
        assert_eq!(found.len(), 2);
        let first = read(f.path(), found[0].span).unwrap();
        assert_eq!(
            String::from_utf8(first).unwrap(),
            "Subject: First\n\nHello\nFrom the start\n"
        );
        let second = read(f.path(), found[1].span).unwrap();
        assert_eq!(
            String::from_utf8(second).unwrap(),
            "Subject: Second\n\nBody\n\n"
        );
        assert_ne!(found[0].digest, found[1].digest);
    }

    #[test]
    fn only_the_separator_is_left_out_of_an_email() {
        // An email with no body keeps the empty line after its headers, and
        // one whose body ends in empty lines keeps all but the separator.
        let f = write(
            "From a@x.example Mon Jan  1 00:00:00 2024\r\nSubject: A\r\n\r\n\r\n\
From b@x.example Mon Jan  1 00:00:00 2024\r\nSubject: B\r\n\r\nText\r\n\r\n\r\n\r\n\
From c@x.example Mon Jan  1 00:00:00 2024\r\nSubject: C\r\n\r\nEnd\r\n",
        );
        let found = scan(f.path(), true, |_| true).unwrap();
        let bytes: Vec<Vec<u8>> = found
            .iter()
            .map(|e| read(f.path(), e.span).unwrap())
            .collect();
        assert_eq!(
            bytes,
            [
                b"Subject: A\r\n\r\n".to_vec(),
                b"Subject: B\r\n\r\nText\r\n\r\n\r\n".to_vec(),
                b"Subject: C\r\n\r\nEnd\r\n".to_vec(),
            ]
        );
    }

    #[test]
    fn the_fingerprint_is_of_the_bytes_read_and_a_changed_file_fails() {
        let f = write(TWO);
        let found = scan(f.path(), true, |_| true).unwrap();
        for email in &found {
            assert!(read_checked(f.path(), email.span, &email.digest).is_ok());
        }
        // Another export in its place, the same length.
        let other = TWO.replace("First", "Fifth");
        std::fs::write(f.path(), other).unwrap();
        assert!(read_checked(f.path(), found[0].span, &found[0].digest).is_err());
        assert!(read_checked(f.path(), found[1].span, &found[1].digest).is_ok());
        assert!(check(f.path(), found[0].span, &found[0].digest).is_err());
        assert!(check(f.path(), found[1].span, &found[1].digest).is_ok());
    }

    #[test]
    fn a_scan_stops_when_asked() {
        let f = write(&"From a@x.example Mon Jan  1 00:00:00 2024\nX\n\n".repeat(400_000));
        let size = std::fs::metadata(f.path()).unwrap().len();
        let mut heard = Vec::new();
        assert!(matches!(
            scan(f.path(), false, |pos| {
                heard.push(pos);
                false
            }),
            Err(CoreError::Cancelled)
        ));
        // Asked after the first MiB, long before the end.
        assert_eq!(heard.len(), 1);
        assert!(heard[0] < size / 2, "heard only at {}", heard[0]);
        // A file under a MiB hears it at its end.
        let small = write(TWO);
        assert!(matches!(
            scan(small.path(), false, |_| false),
            Err(CoreError::Cancelled)
        ));
    }

    #[test]
    fn a_from_line_inside_a_paragraph_is_not_a_new_email() {
        let f = write(
            "From a@x.example Mon Jan  1 00:00:00 2024\nSubject: One\n\nText\nFrom here on it continues\n",
        );
        let found = scan(f.path(), false, |_| true).unwrap();
        assert_eq!(found.len(), 1);
    }

    #[test]
    fn the_same_email_has_the_same_fingerprint_wherever_it_is() {
        let a = write(TWO);
        let b = write(&format!(
            "From x@x.example Wed Jan  3 00:00:00 2024\nSubject: Other\n\nX\n\n{TWO}"
        ));
        let fa = scan(a.path(), true, |_| true).unwrap();
        let fb = scan(b.path(), true, |_| true).unwrap();
        assert_eq!(fa[0].digest, fb[1].digest);
        assert_eq!(fa[1].digest, fb[2].digest);
    }

    #[test]
    fn crlf_files_and_a_missing_final_newline_work() {
        let f = write("From a@x.example Mon Jan  1 00:00:00 2024\r\nSubject: One\r\n\r\nText");
        let found = scan(f.path(), false, |_| true).unwrap();
        assert_eq!(found.len(), 1);
        assert_eq!(
            read(f.path(), found[0].span).unwrap(),
            b"Subject: One\r\n\r\nText"
        );
    }

    #[test]
    fn an_empty_file_has_no_emails() {
        let f = write("");
        assert!(scan(f.path(), true, |_| true).unwrap().is_empty());
    }

    #[test]
    fn a_file_that_shrank_since_the_scan_fails_to_read() {
        let f = write(TWO);
        let found = scan(f.path(), false, |_| true).unwrap();
        f.as_file().set_len(10).unwrap();
        assert!(read(f.path(), found[1].span).is_err());
    }

    #[test]
    fn a_copy_is_unescaped_and_refused_when_the_bytes_changed() {
        let f = write(TWO);
        let found = scan(f.path(), true, |_| true).unwrap();
        let mut out = Vec::new();
        copy_checked(f.path(), found[0].span, &found[0].digest, &mut out).unwrap();
        assert_eq!(
            out,
            read_checked(f.path(), found[0].span, &found[0].digest).unwrap()
        );
        assert!(String::from_utf8(out.clone())
            .unwrap()
            .contains("\nFrom the start"));
        let mut out = Vec::new();
        assert!(copy_checked(f.path(), found[0].span, &found[1].digest, &mut out).is_err());
    }
}
