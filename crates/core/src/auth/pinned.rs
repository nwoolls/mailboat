//! The HTTP client for the paid option's requests: the paid client's token
//! requests (`auth::oauth`) and the license checks (`license`). It trusts
//! only certificate authorities built into the app (Mozilla's list, through
//! `webpki-root-certs`), not the ones the operating system trusts. Someone
//! who adds their own authority to the computer, to read the app's traffic
//! through a proxy, can't read the paid client's secret on its way to
//! Google, or answer a license check in the store's place. A network that
//! inspects TLS (some company networks do) stops the paid route for the
//! same reason (owner, 2026-12-15).

use std::time::Duration;

use crate::error::{CoreError, Result};

/// What a request on this client says when the server's certificate comes
/// from an authority the client doesn't trust. Google's and the store's own
/// certificates come from trusted ones, so the likely cause is a network
/// that inspects secure connections, though the app can't be sure.
pub const UNTRUSTED_NETWORK: &str =
    "Your subscription can’t connect securely on this network. It may be inspecting secure connections, as some company networks do. Try another network.";

/// Whether `e` stopped at a certificate from an authority the client
/// doesn't trust. reqwest keeps the TLS library's error in its chain of
/// causes, which rustls words "invalid peer certificate: UnknownIssuer".
/// Its other certificate failures (expired, for another name, revoked)
/// aren't the network's doing, and stay network errors.
pub(crate) fn untrusted_certificate(e: &reqwest::Error) -> bool {
    let mut cause: Option<&(dyn std::error::Error + 'static)> = Some(e);
    while let Some(err) = cause {
        if err
            .to_string()
            .contains("invalid peer certificate: UnknownIssuer")
        {
            return true;
        }
        cause = err.source();
    }
    false
}

/// A failed request on this client, as the app's error: a certificate it
/// doesn't trust says why, anything else is a network error.
pub(crate) fn net_error(e: reqwest::Error) -> CoreError {
    if untrusted_certificate(&e) {
        CoreError::PaidRoute(UNTRUSTED_NETWORK.into())
    } else {
        crate::gmail::client::net_error(e)
    }
}

/// The client, trusting Mozilla's list only.
pub fn client() -> Result<reqwest::Client> {
    let roots = webpki_root_certs::TLS_SERVER_ROOT_CERTS
        .iter()
        .map(|der| reqwest::Certificate::from_der(der))
        .collect::<std::result::Result<Vec<_>, _>>()
        .map_err(|_| {
            CoreError::Other("couldn't read the built-in certificate authorities".into())
        })?;
    with_roots(roots)
}

/// A client that trusts only `roots` and follows no redirect: a redirect
/// would send the request's body (the client secret, a license key) to
/// wherever it points (the `oauth2` crate asks for this too).
pub(crate) fn with_roots(roots: Vec<reqwest::Certificate>) -> Result<reqwest::Client> {
    reqwest::Client::builder()
        .user_agent(format!("{}/{}", crate::brand::NAME, crate::brand::VERSION))
        .timeout(Duration::from_secs(60))
        .https_only(true)
        .redirect(reqwest::redirect::Policy::none())
        .tls_certs_only(roots)
        .build()
        .map_err(|_| CoreError::Other("couldn't set up the paid option's connection".into()))
}
