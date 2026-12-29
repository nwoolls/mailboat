//! Gmail's emoji reactions: an ordinary reply with one more part, which
//! says the emoji (developers.google.com/workspace/gmail/reactions/format).
//! The emoji is kept once the email's body is read, and
//! `query::thread_detail` says which email it answers.

use serde::Deserialize;

pub const MIME_TYPE: &str = "text/vnd.google.email-reaction+json";

/// The emoji a reaction's part says, checked as Google asks: version 1 and
/// exactly one emoji. Anything else is an ordinary email. An emoji with more
/// than one spelling (❤ and ❤️) comes back in one, so they count together.
pub fn read(json: &str) -> Option<String> {
    #[derive(Deserialize)]
    struct Part {
        version: serde_json::Value,
        emoji: String,
    }
    let part: Part = serde_json::from_str(json).ok()?;
    let emoji = known(&part.emoji)?;
    (part.version.as_i64() == Some(1)).then_some(emoji)
}

/// `emoji` in the one spelling the app uses, if it's exactly one emoji.
pub fn known(emoji: &str) -> Option<String> {
    emojis::get(emoji).map(|e| e.as_str().to_string())
}

/// Whether an `In-Reply-To` header names the email with this `Message-ID`.
/// It must name just one.
pub fn answers(in_reply_to: &str, message_id: &str) -> bool {
    let id = |s: &str| s.trim().trim_matches(['<', '>']).trim().to_string();
    let wanted = id(in_reply_to);
    !wanted.is_empty() && wanted == id(message_id)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn one_emoji_and_version_one_make_a_reaction() {
        for emoji in ["🙃", "🎉", "❤️", "👍🏽", "👩🏼‍❤️‍👨🏾", "🇵🇹"]
        {
            let json = serde_json::json!({ "emoji": emoji, "version": 1 }).to_string();
            assert_eq!(read(&json).as_deref(), Some(emoji));
        }
        let plain = "{\"emoji\":\"\u{2764}\",\"version\":1}";
        assert_eq!(read(plain).as_deref(), Some("\u{2764}\u{fe0f}"));
    }

    /// Google's own examples of invalid parts, and a few more.
    #[test]
    fn anything_else_is_an_ordinary_email() {
        for json in [
            r#"{"emoji":"🙃","version":1"#,
            r#"{"emoji":"🙃","version":1,}"#,
            r#"{"emoji":"🙃"}"#,
            r#"{"version":1}"#,
            r#"{"emoji":"🙃","version":2}"#,
            r#"{"emoji":"🙃","version":"1"}"#,
            r#"{"emoji":"🙃","version":1.5}"#,
            r#"{"emoji":"","version":1}"#,
            r#"{"emoji":"A","version":1}"#,
            r#"{"emoji":"🙃🙃","version":1}"#,
            r#"{"emoji":"🙃 hi","version":1}"#,
            "{\"emoji\":\"👩🏼\u{200d}\u{200d}👨🏾\",\"version\":1}",
        ] {
            assert_eq!(read(json), None, "{json}");
        }
    }

    #[test]
    fn it_answers_the_one_email_it_names() {
        assert!(answers("<a@x.example>", " <a@x.example> "));
        assert!(!answers("<a@x.example>", "<b@x.example>"));
        assert!(!answers("<a@x.example> <b@x.example>", "<a@x.example>"));
        assert!(!answers("", ""));
    }
}
