//! Images placed in the body of a message being written (dropped or
//! pasted in). The editor holds each one as a `data:` address; a sent or
//! saved message carries it as an inline part that the HTML shows as
//! `cid:…`, as Gmail does. Reopening a saved draft turns those parts back
//! into `data:` addresses for the editor.

use base64::Engine;
use lol_html::{element, rewrite_str, RewriteStrSettings};

use super::Files;
use crate::error::{CoreError, Result};
use crate::mail::entities::decode_entities;

/// The image types that go inline: those every mail app shows. Another
/// image is left out of the body (the editor's paste of an odd type);
/// as a file it can still be attached.
const INLINE_TYPES: [&str; 4] = ["image/png", "image/jpeg", "image/gif", "image/webp"];

/// The body with each embedded image moved into its own part: the HTML,
/// and the parts as (Content-ID, MIME type, bytes). The same image placed
/// twice goes once. Any other `data:` image (a type that doesn't go
/// inline, or not in base64) is left out, never sent as a `data:` address;
/// the editor doesn't take those in the first place.
pub fn to_parts(html: &str) -> Result<(String, Files)> {
    // "data" rather than "data:": the colon may be written as a reference.
    if !html.to_ascii_lowercase().contains("data") {
        return Ok((html.to_string(), Vec::new()));
    }
    let mut parts: Files = Vec::new();
    let mut seen: Vec<String> = Vec::new();
    let mut bad = false;
    let out = rewrite_str(
        html,
        RewriteStrSettings::new().append_element_content_handler(element!("img[src]", |el| {
            let Some(src) = el.get_attribute("src").map(|s| decode_entities(&s)) else {
                return Ok(());
            };
            if !is_data(&src) {
                return Ok(());
            }
            let Some((mime_type, data)) =
                data_image(&src).filter(|(m, _)| INLINE_TYPES.contains(&m.as_str()))
            else {
                el.remove();
                return Ok(());
            };
            let cid = match seen.iter().position(|s| *s == src) {
                Some(i) => parts[i].0.clone(),
                None => {
                    let data: String = data.chars().filter(|c| !c.is_ascii_whitespace()).collect();
                    let Ok(bytes) = base64::engine::general_purpose::STANDARD.decode(data) else {
                        bad = true;
                        return Ok(());
                    };
                    let cid = new_content_id();
                    parts.push((cid.clone(), mime_type, bytes));
                    seen.push(src.clone());
                    cid
                }
            };
            el.set_attribute("src", &format!("cid:{cid}"))?;
            Ok(())
        })),
    )
    .map_err(|e| CoreError::Other(format!("could not read the message's images: {e}")))?;
    if bad {
        return Err(CoreError::Invalid(
            "An image in the message couldn't be read.".into(),
        ));
    }
    Ok((out, parts))
}

/// Whether an image part goes back into the body when a draft is reopened
/// (a type the editor shows); any other part stays a file.
pub fn goes_inline(mime_type: &str) -> bool {
    INLINE_TYPES.contains(&mime_type.trim().to_ascii_lowercase().as_str())
}

/// The Content-IDs the body's images name (`cid:`), as [`content_id`]
/// reads them.
pub fn referenced_ids(html: &str) -> Vec<String> {
    let mut ids = Vec::new();
    if !html.to_ascii_lowercase().contains("cid") {
        return ids;
    }
    let _ = rewrite_str(
        html,
        RewriteStrSettings::new().append_element_content_handler(element!("img[src]", |el| {
            if let Some(id) = el.get_attribute("src").and_then(|s| content_id(&s)) {
                ids.push(id);
            }
            Ok(())
        })),
    );
    ids
}

/// The body with the images of its own parts back as `data:` addresses,
/// for the editor. `parts` are (Content-ID, MIME type, bytes); a `cid:`
/// with no part, or of a type that doesn't go inline, stays as it is.
pub fn from_parts(html: &str, parts: &Files) -> String {
    if parts.is_empty() || !html.to_ascii_lowercase().contains("cid") {
        return html.to_string();
    }
    let rewritten = rewrite_str(
        html,
        RewriteStrSettings::new().append_element_content_handler(element!("img[src]", |el| {
            let Some(cid) = el.get_attribute("src").and_then(|s| content_id(&s)) else {
                return Ok(());
            };
            let found = parts
                .iter()
                .find(|(id, mime_type, _)| same_content_id(id, &cid) && goes_inline(mime_type));
            if let Some((_, mime_type, bytes)) = found {
                let data = base64::engine::general_purpose::STANDARD.encode(bytes);
                el.set_attribute(
                    "src",
                    &format!(
                        "data:{};base64,{data}",
                        mime_type.trim().to_ascii_lowercase()
                    ),
                )?;
            }
            Ok(())
        })),
    );
    rewritten.unwrap_or_else(|_| html.to_string())
}

/// The Content-ID a `cid:` address names, as a part's header gives it:
/// references and percent-escapes decoded, without angle brackets.
pub fn content_id(src: &str) -> Option<String> {
    let src = decode_entities(src);
    let src = src.trim();
    let rest = src.get(..4).filter(|s| s.eq_ignore_ascii_case("cid:"))?;
    let id = &src[rest.len()..];
    let id = percent_encoding::percent_decode_str(id.trim()).decode_utf8_lossy();
    let id = id
        .trim()
        .trim_start_matches('<')
        .trim_end_matches('>')
        .trim();
    (!id.is_empty()).then(|| id.to_string())
}

/// Two Content-IDs are the same, ignoring case and angle brackets.
pub fn same_content_id(a: &str, b: &str) -> bool {
    let bare = |s: &str| {
        s.trim()
            .trim_start_matches('<')
            .trim_end_matches('>')
            .trim()
            .to_string()
    };
    bare(a).eq_ignore_ascii_case(&bare(b))
}

fn is_data(src: &str) -> bool {
    src.trim()
        .get(..5)
        .is_some_and(|s| s.eq_ignore_ascii_case("data:"))
}

/// (MIME type, base64 data) of a `data:image/…;base64,…` address, read
/// without regard to case.
fn data_image(src: &str) -> Option<(String, &str)> {
    let src = src.trim();
    if !is_data(src) {
        return None;
    }
    let (head, data) = src[5..].split_once(',')?;
    let head = head.trim().to_ascii_lowercase();
    let mime_type = head.strip_suffix(";base64")?.trim().to_string();
    mime_type
        .starts_with("image/")
        .then(|| (mime_type, data.trim()))
}

/// A Content-ID for a new part, shaped like Gmail's own.
fn new_content_id() -> String {
    format!("ii_{:016x}", fastrand::u64(..))
}

#[cfg(test)]
mod tests {
    use super::*;

    fn data(mime: &str, bytes: &[u8]) -> String {
        format!(
            "data:{mime};base64,{}",
            base64::engine::general_purpose::STANDARD.encode(bytes)
        )
    }

    #[test]
    fn embedded_images_become_parts() {
        let png = data("image/png", &[1, 2, 3]);
        let html = format!(r#"<p>Hi <img src="{png}" alt="map"> there</p>"#);
        let (out, parts) = to_parts(&html).unwrap();
        assert_eq!(parts.len(), 1);
        let (cid, mime, bytes) = &parts[0];
        assert_eq!(mime, "image/png");
        assert_eq!(bytes, &vec![1, 2, 3]);
        assert!(out.contains(&format!(r#"src="cid:{cid}""#)), "{out}");
        assert!(out.contains(r#"alt="map""#), "{out}");
        assert!(!out.contains("data:"), "{out}");
    }

    #[test]
    fn the_same_image_twice_is_one_part() {
        let png = data("image/png", &[9, 9]);
        let html = format!(r#"<img src="{png}"><img src="{png}">"#);
        let (out, parts) = to_parts(&html).unwrap();
        assert_eq!(parts.len(), 1);
        assert_eq!(out.matches(&format!("cid:{}", parts[0].0)).count(), 2);
    }

    #[test]
    fn other_images_are_left_alone() {
        let html = r#"<img src="https://img.example/logo.png"><img src="cid:sig@x">"#;
        let (out, parts) = to_parts(html).unwrap();
        assert!(parts.is_empty());
        assert_eq!(out, html);
    }

    #[test]
    fn an_image_type_that_does_not_go_inline_is_dropped() {
        let svg = data("image/svg+xml", b"<svg/>");
        let (out, parts) = to_parts(&format!(r#"<p>a<img src="{svg}">b</p>"#)).unwrap();
        assert!(parts.is_empty());
        assert_eq!(out, "<p>ab</p>");
    }

    #[test]
    fn data_addresses_are_read_as_a_browser_reads_them() {
        // Any case, entity-encoded padding, base64 wrapped over lines.
        let html = concat!(
            r#"<img src="DATA:IMAGE/PNG;BASE64,AQID">"#,
            r#"<img src="data:image/gif;base64,AQ&#61;&#61;">"#,
            "<img src=\"data:image/jpeg;base64,AQ\n ID\">",
        );
        let (out, parts) = to_parts(html).unwrap();
        assert_eq!(parts.len(), 3, "{out}");
        assert_eq!(parts[0].1, "image/png");
        assert_eq!(parts[1].2, vec![1]);
        assert_eq!(parts[2].2, vec![1, 2, 3]);
        assert!(!out.to_ascii_lowercase().contains("data:"), "{out}");
    }

    #[test]
    fn a_scheme_written_as_a_reference_is_still_read() {
        let (out, parts) = to_parts(r#"<img src="data&#58;image/png;base64,AQ==">"#).unwrap();
        assert_eq!(parts.len(), 1, "{out}");
        assert!(!out.contains("data"), "{out}");
        let html = r#"<img src="cid&#58;map@x.example">"#;
        assert_eq!(referenced_ids(html), vec!["map@x.example".to_string()]);
        let parts = vec![(
            "map@x.example".to_string(),
            "image/png".to_string(),
            vec![1],
        )];
        assert!(from_parts(html, &parts).contains("data:image/png;base64,AQ=="));
    }

    #[test]
    fn a_data_image_that_is_not_base64_is_never_sent_as_it_is() {
        let html = r#"<p>a<img src="data:image/svg+xml,%3Csvg%2F%3E">b</p>"#;
        let (out, parts) = to_parts(html).unwrap();
        assert!(parts.is_empty());
        assert_eq!(out, "<p>ab</p>");
    }

    #[test]
    fn content_ids_are_read_as_their_header_gives_them() {
        assert_eq!(
            content_id("cid:logo%40x.example").as_deref(),
            Some("logo@x.example")
        );
        assert_eq!(content_id(" CID:<ii_1> ").as_deref(), Some("ii_1"));
        assert_eq!(content_id("https://img.x.example/a.png"), None);
        assert!(same_content_id("<ii_1>", "II_1"));
        let html = r#"<img src="cid:logo%40x.example"><img src="https://img.x.example/a.png">"#;
        assert_eq!(referenced_ids(html), vec!["logo@x.example".to_string()]);
        let parts = vec![(
            "logo@x.example".to_string(),
            "image/png".to_string(),
            vec![1],
        )];
        assert!(from_parts(html, &parts).contains("data:image/png;base64,AQ=="));
    }

    #[test]
    fn unreadable_data_is_refused() {
        let html = r#"<img src="data:image/png;base64,***">"#;
        assert!(matches!(to_parts(html), Err(CoreError::Invalid(_))));
    }

    #[test]
    fn parts_come_back_as_data_for_the_editor() {
        let png = data("image/jpeg", &[4, 5, 6]);
        let html = format!(r#"<p><img src="{png}" width="200"></p>"#);
        let (sent, parts) = to_parts(&html).unwrap();
        assert_eq!(from_parts(&sent, &parts), html);
    }

    #[test]
    fn a_cid_without_its_part_stays() {
        let parts = vec![("ii_1".to_string(), "image/png".to_string(), vec![1])];
        let html = r#"<img src="cid:other@x"><img src="CID:II_1">"#;
        let out = from_parts(html, &parts);
        assert!(out.contains(r#"src="cid:other@x""#), "{out}");
        assert!(out.contains(r#"src="data:image/png;base64,AQ==""#), "{out}");
    }
}
