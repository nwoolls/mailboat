//! Images placed in the body of a message being written (dropped or
//! pasted in). The editor holds each one as a `data:` address; a sent or
//! saved message carries it as an inline part that the HTML shows as
//! `cid:…`, as Gmail does. Reopening a saved draft turns those parts back
//! into `data:` addresses for the editor.

use base64::Engine;
use lol_html::{element, rewrite_str, RewriteStrSettings};

use super::Files;
use crate::error::{CoreError, Result};

/// The image types that go inline: those every mail app shows. Another
/// image is left out of the body (the editor's paste of an odd type);
/// as a file it can still be attached.
const INLINE_TYPES: [&str; 4] = ["image/png", "image/jpeg", "image/gif", "image/webp"];

/// The body with each embedded image moved into its own part: the HTML,
/// and the parts as (Content-ID, MIME type, bytes). The same image placed
/// twice goes once.
pub fn to_parts(html: &str) -> Result<(String, Files)> {
    if !html.contains("data:") {
        return Ok((html.to_string(), Vec::new()));
    }
    let mut parts: Files = Vec::new();
    let mut seen: Vec<String> = Vec::new();
    let mut bad = false;
    let out = rewrite_str(
        html,
        RewriteStrSettings::new().append_element_content_handler(element!("img[src]", |el| {
            let Some(src) = el.get_attribute("src") else {
                return Ok(());
            };
            let Some((mime_type, data)) = data_image(&src) else {
                return Ok(());
            };
            if !INLINE_TYPES.contains(&mime_type.as_str()) {
                el.remove();
                return Ok(());
            }
            let cid = match seen.iter().position(|s| *s == src) {
                Some(i) => parts[i].0.clone(),
                None => {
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

/// The body with the images of its own parts back as `data:` addresses,
/// for the editor. `parts` are (Content-ID, MIME type, bytes); a `cid:`
/// with no part, or of a type that doesn't go inline, stays as it is.
pub fn from_parts(html: &str, parts: &Files) -> String {
    if parts.is_empty() || !html.to_ascii_lowercase().contains("cid:") {
        return html.to_string();
    }
    let rewritten = rewrite_str(
        html,
        RewriteStrSettings::new().append_element_content_handler(element!("img[src]", |el| {
            let Some(src) = el.get_attribute("src") else {
                return Ok(());
            };
            let Some(cid) = src
                .get(..4)
                .filter(|s| s.eq_ignore_ascii_case("cid:"))
                .map(|_| src[4..].trim())
            else {
                return Ok(());
            };
            let found = parts.iter().find(|(id, mime_type, _)| {
                id.eq_ignore_ascii_case(cid)
                    && INLINE_TYPES.contains(&mime_type.to_ascii_lowercase().as_str())
            });
            if let Some((_, mime_type, bytes)) = found {
                let data = base64::engine::general_purpose::STANDARD.encode(bytes);
                el.set_attribute(
                    "src",
                    &format!("data:{};base64,{data}", mime_type.to_ascii_lowercase()),
                )?;
            }
            Ok(())
        })),
    );
    rewritten.unwrap_or_else(|_| html.to_string())
}

/// (MIME type, base64 data) of a `data:image/…;base64,…` address.
fn data_image(src: &str) -> Option<(String, &str)> {
    let rest = src.trim().strip_prefix("data:")?;
    let (head, data) = rest.split_once(',')?;
    let mime_type = head.strip_suffix(";base64")?.trim().to_ascii_lowercase();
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
