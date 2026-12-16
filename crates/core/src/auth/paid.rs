//! The paid option's Google client (`docs/PAID.md`): the app's own
//! Google-verified client, built only into official builds. `build.rs`
//! scrambles its ID and secret into `OUT_DIR`; this module unscrambles them
//! only when they're needed, and `OAuthClientConfig` wipes the secret when
//! it's dropped.
//!
//! Nothing here decides whether someone may use the paid client: that's the
//! license check's job. This module only holds the client and recognizes its
//! ID, so the free route can refuse it.

use zeroize::Zeroize;

use super::config::OAuthClientConfig;
use super::scramble;

/// The name recorded in `accounts.oauth_client` for an account signed in
/// through the paid client.
pub const PAID_CLIENT: &str = "paid";

/// The scrambled values `build.rs` writes for an official build.
pub(crate) struct Scrambled {
    seed: [u64; 2],
    id: &'static [u8],
    secret: &'static [u8],
}

include!(concat!(env!("OUT_DIR"), "/paid_client.rs"));

/// Whether this build carries the paid client. A copy built from the public
/// code doesn't, and offers only the free route.
pub fn available() -> bool {
    PAID.is_some()
}

/// The paid client, for a sign-in or a token refresh on the paid route.
pub fn client() -> Option<OAuthClientConfig> {
    PAID.as_ref().and_then(unscramble)
}

/// Whether `client_id` belongs to the paid option: someone who copies a paid
/// client's ID and secret into the free route's credentials file or
/// environment variables is not on the free route.
///
/// It matches every client in the paid client's Google Cloud project, not
/// only this build's. The stable and the beta clients share that project, so
/// a stable build also refuses the beta client and a beta build the stable
/// one, without either build carrying the other's ID. A Google client ID
/// starts with its project's number (`123456789012-….apps.googleusercontent.com`).
pub fn is_paid_client_id(client_id: &str) -> bool {
    PAID.as_ref().is_some_and(|p| matches_project(p, client_id))
}

/// Whether `config` is the paid client: the one `client()` gives, or one
/// in its Google Cloud project however it got here. Its token requests
/// trust only built-in certificate authorities (`auth::oauth`).
pub fn is_paid(config: &OAuthClientConfig) -> bool {
    is_paid_with(PAID.as_ref(), config)
}

fn is_paid_with(paid: Option<&Scrambled>, config: &OAuthClientConfig) -> bool {
    config.name == PAID_CLIENT || paid.is_some_and(|p| matches_project(p, &config.client_id))
}

fn unscramble(p: &Scrambled) -> Option<OAuthClientConfig> {
    let seed = scramble::seed(p.seed);
    let id = String::from_utf8(scramble::apply(p.id, seed, scramble::ID_STREAM)).ok()?;
    let secret =
        String::from_utf8(scramble::apply(p.secret, seed, scramble::SECRET_STREAM)).ok()?;
    let mut config = OAuthClientConfig::google(id, secret);
    config.name = PAID_CLIENT.into();
    Some(config)
}

fn matches_project(p: &Scrambled, client_id: &str) -> bool {
    let mut id = scramble::apply(p.id, scramble::seed(p.seed), scramble::ID_STREAM);
    let given = client_id.trim().as_bytes();
    let same = match (project_number(&id), project_number(given)) {
        (Some(paid), Some(given)) => paid == given,
        // A paid ID without a project number (never expected): the exact ID.
        (None, _) => id == given,
        (Some(_), None) => false,
    };
    id.zeroize();
    same
}

/// The digits before the first `-` of a Google client ID.
fn project_number(id: &[u8]) -> Option<&[u8]> {
    let end = id.iter().position(|&b| b == b'-')?;
    let digits = &id[..end];
    (!digits.is_empty() && digits.iter().all(u8::is_ascii_digit)).then_some(digits)
}

#[cfg(test)]
mod tests {
    use super::*;

    const ID: &str = "123-paid.apps.googleusercontent.com";
    const SECRET: &str = "GOCSPX-made-up-secret";

    /// What `build.rs` would write for `ID` and `SECRET`, leaked so the test
    /// has `'static` slices like the real constant.
    fn scrambled(parts: [u64; 2]) -> Scrambled {
        let seed = scramble::seed(parts);
        Scrambled {
            seed: parts,
            id: scramble::apply(ID.as_bytes(), seed, scramble::ID_STREAM).leak(),
            secret: scramble::apply(SECRET.as_bytes(), seed, scramble::SECRET_STREAM).leak(),
        }
    }

    #[test]
    fn unscrambles_to_the_paid_client() {
        let config = unscramble(&scrambled([7, 11])).unwrap();
        assert_eq!(config.name, PAID_CLIENT);
        assert_eq!(config.client_id, ID);
        assert_eq!(config.client_secret, SECRET);
        // Google's endpoints, as for every client.
        assert_eq!(
            config.token_uri,
            OAuthClientConfig::google(String::new(), String::new()).token_uri
        );
    }

    #[test]
    fn scrambled_bytes_hold_neither_value_in_plain() {
        let p = scrambled([0x1234_5678, 0x9abc_def0]);
        let contains =
            |hay: &[u8], needle: &str| hay.windows(needle.len()).any(|w| w == needle.as_bytes());
        assert!(!contains(p.id, ID));
        assert!(!contains(p.secret, SECRET));
        // Nor any recognizable piece of them.
        assert!(!contains(p.id, "googleusercontent"));
        assert!(!contains(p.secret, "GOCSPX"));
    }

    #[test]
    fn different_seeds_scramble_differently() {
        assert_ne!(scrambled([1, 2]).secret, scrambled([3, 4]).secret);
    }

    #[test]
    fn only_the_paid_client_counts_as_paid() {
        let paid = scrambled([7, 8]);
        let mut config =
            OAuthClientConfig::google("456-own.apps.googleusercontent.com".into(), "s".into());
        assert!(!is_paid_with(Some(&paid), &config));
        assert!(!is_paid_with(None, &config));
        // Named as the paid client, whatever its ID.
        config.name = PAID_CLIENT.into();
        assert!(is_paid_with(None, &config));
        // Under the free route's name, but in the paid client's project.
        let other =
            OAuthClientConfig::google("123-other.apps.googleusercontent.com".into(), "s".into());
        assert!(is_paid_with(Some(&paid), &other));
        assert!(!is_paid_with(None, &other));
    }

    #[test]
    fn the_id_and_the_secret_use_different_key_streams() {
        let seed = scramble::seed([5, 6]);
        let a = scramble::apply(&[0; 16], seed, scramble::ID_STREAM);
        let b = scramble::apply(&[0; 16], seed, scramble::SECRET_STREAM);
        assert_ne!(a, b);
    }

    #[test]
    fn recognizes_every_client_in_the_paid_project_and_nothing_else() {
        let p = scrambled([9, 10]);
        assert!(matches_project(&p, ID));
        assert!(matches_project(&p, &format!("  {ID}\n")));
        // Another client in the same project: the other channel's.
        assert!(matches_project(&p, "123-beta.apps.googleusercontent.com"));
        // Another project, even one whose number starts the same way.
        assert!(!matches_project(&p, "1234-own.apps.googleusercontent.com"));
        assert!(!matches_project(&p, "12-own.apps.googleusercontent.com"));
        assert!(!matches_project(&p, "own.apps.googleusercontent.com"));
        assert!(!matches_project(&p, ""));
    }

    /// What the build was asked to carry, checked against what it carries.
    /// `scripts/check-paid-build.sh` (run in CI) sets `PAID_CLIENT_EXPECTED`
    /// to `absent`, or to `present` with the made-up client's ID and secret
    /// in `PAID_CLIENT_EXPECTED_ID` and `PAID_CLIENT_EXPECTED_SECRET`; an
    /// ordinary test run sets neither.
    #[test]
    fn the_build_carries_the_client_it_was_given() {
        match std::env::var("PAID_CLIENT_EXPECTED").as_deref() {
            Ok("present") => {
                let id = std::env::var("PAID_CLIENT_EXPECTED_ID").unwrap();
                assert!(available());
                let config = client().expect("the paid client decodes");
                assert_eq!(config.client_id, id);
                assert_eq!(config.name, PAID_CLIENT);
                // Compared without printing either value on failure.
                let secret = std::env::var("PAID_CLIENT_EXPECTED_SECRET").unwrap();
                assert!(config.client_secret == secret, "the decoded secret differs");
                assert!(is_paid_client_id(&id));
            }
            Ok("absent") => {
                assert!(!available());
                assert!(client().is_none());
                assert!(!is_paid_client_id(ID));
            }
            Ok(other) => panic!("PAID_CLIENT_EXPECTED is {other:?}"),
            Err(_) => {}
        }
    }
}
