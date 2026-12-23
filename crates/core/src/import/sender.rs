//! An email's `From` header, which Gmail needs exactly one of: it refuses
//! an email with none or several ("Expected a single 'From' header").
//!
//! Several are trimmed to the first before the email is sent, as nothing
//! is made up. An email with none is skipped and listed; the person can
//! ask for it to be imported with a stand-in sender ([`with_sender`]).
//! Only the header lines are looked at or changed; the body is left as it
//! is, byte for byte.

/// How many `From` headers an email has.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Senders {
    None,
    One,
    Several,
}

/// The `From` line added to an email that has none, when the person asks.
/// `.invalid` is reserved (RFC 2606), so it's never someone's address.
pub const STAND_IN: &str = "From: Unknown sender <unknown@invalid>";

/// The header block's lines: each with its line ending, a field's
/// continuation lines (starting with a space or tab) apart from it. Ends
/// before the empty line that ends the headers (or at the end of an email
/// with no body).
fn header_lines(raw: &[u8]) -> impl Iterator<Item = (usize, &[u8])> {
    let mut at = 0usize;
    raw.split_inclusive(|&b| b == b'\n')
        .map(move |line| {
            let start = at;
            at += line.len();
            (start, line)
        })
        .take_while(|(_, line)| !matches!(*line, b"\n" | b"\r\n"))
}

/// Whether a header line starts a field named `From`.
fn is_from(line: &[u8]) -> bool {
    let Some(colon) = line.iter().position(|&b| b == b':') else {
        return false;
    };
    // A continuation line, or no name at all.
    if matches!(line.first(), Some(b' ' | b'\t') | None) {
        return false;
    }
    line[..colon].trim_ascii().eq_ignore_ascii_case(b"from")
}

fn is_continuation(line: &[u8]) -> bool {
    matches!(line.first(), Some(b' ' | b'\t'))
}

/// How many `From` headers `raw` has.
pub fn count(raw: &[u8]) -> Senders {
    match header_lines(raw).filter(|(_, line)| is_from(line)).count() {
        0 => Senders::None,
        1 => Senders::One,
        _ => Senders::Several,
    }
}

/// `raw` with every `From` header after the first left out (with its
/// continuation lines). Unchanged when it has one or none.
pub fn first_only(raw: &[u8]) -> Vec<u8> {
    let mut drop: Vec<(usize, usize)> = Vec::new();
    let mut seen = false;
    let mut dropping = false;
    for (start, line) in header_lines(raw) {
        if is_continuation(line) {
            if dropping {
                drop.push((start, start + line.len()));
            }
            continue;
        }
        dropping = false;
        if is_from(line) {
            if seen {
                dropping = true;
                drop.push((start, start + line.len()));
            }
            seen = true;
        }
    }
    if drop.is_empty() {
        return raw.to_vec();
    }
    let mut out = Vec::with_capacity(raw.len());
    let mut at = 0;
    for (start, end) in drop {
        out.extend_from_slice(&raw[at..start]);
        at = end;
    }
    out.extend_from_slice(&raw[at..]);
    out
}

/// `raw` with [`STAND_IN`] as its first line, ended the way its own first
/// line is. Unchanged when it already has a `From` header.
pub fn with_sender(raw: &[u8]) -> Vec<u8> {
    if count(raw) != Senders::None {
        return raw.to_vec();
    }
    let crlf = raw
        .iter()
        .position(|&b| b == b'\n')
        .is_some_and(|n| n > 0 && raw[n - 1] == b'\r');
    let mut out = Vec::with_capacity(raw.len() + STAND_IN.len() + 2);
    out.extend_from_slice(STAND_IN.as_bytes());
    out.extend_from_slice(if crlf { b"\r\n" } else { b"\n" });
    out.extend_from_slice(raw);
    out
}

#[cfg(test)]
mod tests {
    use super::*;

    const ONE: &[u8] = b"From: Maya Chen <maya@x.example>\r\nTo: jordan@x.example\r\nSubject: Hi\r\n\r\nFrom: not a header\r\n";

    #[test]
    fn counts_only_header_lines() {
        assert_eq!(count(ONE), Senders::One);
        assert_eq!(
            count(b"To: a@x.example\nSubject: x\n\nFrom: in the body\n"),
            Senders::None
        );
        assert_eq!(
            count(b"FROM: a@x.example\nfrom : b@x.example\n\nbody\n"),
            Senders::Several
        );
        // A continuation line that mentions From isn't a field.
        assert_eq!(
            count(b"Subject: re\n From: folded\nTo: a@x.example\n\nbody\n"),
            Senders::None
        );
        // Headers only, no body.
        assert_eq!(count(b"From: a@x.example\n"), Senders::One);
        assert_eq!(count(b""), Senders::None);
    }

    #[test]
    fn keeps_the_first_sender_of_several() {
        let raw = b"From: Maya <maya@x.example>\r\nFrom: Priya\r\n <priya@x.example>\r\nSubject: x\r\n\r\nFrom: body\r\n";
        let fixed = first_only(raw);
        assert_eq!(
            fixed,
            b"From: Maya <maya@x.example>\r\nSubject: x\r\n\r\nFrom: body\r\n".to_vec()
        );
        assert_eq!(count(&fixed), Senders::One);
        assert_eq!(first_only(ONE), ONE.to_vec());
    }

    #[test]
    fn adds_a_stand_in_only_when_there_is_none() {
        let raw = b"To: jordan@x.example\r\nSubject: \r\n\r\nHello\r\n";
        let fixed = with_sender(raw);
        assert!(fixed.starts_with(b"From: Unknown sender <unknown@invalid>\r\nTo:"));
        assert!(fixed.ends_with(b"\r\n\r\nHello\r\n"));
        assert_eq!(count(&fixed), Senders::One);
        assert_eq!(
            with_sender(b"To: a@x.example\n\nbody\n"),
            b"From: Unknown sender <unknown@invalid>\nTo: a@x.example\n\nbody\n".to_vec()
        );
        assert_eq!(with_sender(ONE), ONE.to_vec());
    }
}
