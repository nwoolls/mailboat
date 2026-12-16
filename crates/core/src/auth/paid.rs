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

/// Whether `client_id` is the paid client's: someone who copies the paid
/// client's ID and secret into the free route's credentials file or
/// environment variables is not on the free route.
pub fn is_paid_client_id(client_id: &str) -> bool {
    PAID.as_ref().is_some_and(|p| matches_id(p, client_id))
}

fn unscramble(p: &Scrambled) -> Option<OAuthClientConfig> {
    let seed = scramble::seed(p.seed);
    let id = String::from_utf8(scramble::apply(p.id, seed, scramble::ID_SALT)).ok()?;
    let secret = String::from_utf8(scramble::apply(p.secret, seed, scramble::SECRET_SALT)).ok()?;
    let mut config = OAuthClientConfig::google(id, secret);
    config.name = PAID_CLIENT.into();
    Some(config)
}

fn matches_id(p: &Scrambled, client_id: &str) -> bool {
    let mut id = scramble::apply(p.id, scramble::seed(p.seed), scramble::ID_SALT);
    let same = id == client_id.trim().as_bytes();
    id.zeroize();
    same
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
            id: scramble::apply(ID.as_bytes(), seed, scramble::ID_SALT).leak(),
            secret: scramble::apply(SECRET.as_bytes(), seed, scramble::SECRET_SALT).leak(),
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
    fn each_build_scrambles_differently() {
        assert_ne!(scrambled([1, 2]).secret, scrambled([3, 4]).secret);
    }

    #[test]
    fn the_id_and_the_secret_use_different_key_streams() {
        let seed = scramble::seed([5, 6]);
        let a = scramble::apply(&[0; 16], seed, scramble::ID_SALT);
        let b = scramble::apply(&[0; 16], seed, scramble::SECRET_SALT);
        assert_ne!(a, b);
    }

    #[test]
    fn recognizes_the_paid_client_id_and_nothing_else() {
        let p = scrambled([9, 10]);
        assert!(matches_id(&p, ID));
        assert!(matches_id(&p, &format!("  {ID}\n")));
        assert!(!matches_id(&p, "123-own.apps.googleusercontent.com"));
        assert!(!matches_id(&p, ""));
    }

    #[test]
    fn a_build_without_the_paid_client_has_none() {
        // CI and copies built from the public code set no paid client.
        if PAID.is_none() {
            assert!(!available());
            assert!(client().is_none());
            assert!(!is_paid_client_id(ID));
        }
    }
}
