//! Desktop OAuth: loopback redirect + PKCE (RFC 8252 / RFC 7636).
//!
//! 1. Listen on 127.0.0.1 on a random port.
//! 2. Open the browser at Google's consent page with a PKCE challenge.
//! 3. Google redirects to the loopback address with a one-time code.
//! 4. Exchange the code (plus the PKCE verifier) for tokens.

use std::future::Future;
use std::pin::Pin;
use std::time::Duration;

use oauth2::basic::{BasicClient, BasicErrorResponseType};
use oauth2::{
    AuthUrl, AuthorizationCode, ClientId, ClientSecret, CsrfToken, PkceCodeChallenge,
    PkceCodeVerifier, RedirectUrl, RefreshToken, RequestTokenError, Scope, TokenResponse as _,
    TokenUrl,
};
use serde::Deserialize;
use tokio::io::{AsyncReadExt, AsyncWriteExt};
use tokio::net::TcpListener;

use super::config::OAuthClientConfig;
use super::paid;
use crate::error::{CoreError, Result};
use crate::gmail::client::net_error;

// The OAuth protocol itself (PKCE, consent URL, code exchange, refresh) comes
// from the `oauth2` crate. This file adds the loopback listener, Google's
// user-info call and the mapping of failures onto the app's errors.

pub const SCOPES: [&str; 8] = [
    "openid",
    "email",
    "profile",
    // Reads, labels, drafts and sends. It already covers everything
    // `gmail.compose` would (drafts, sending), so that one isn't asked for:
    // one box fewer on Google's permissions screen.
    GMAIL_MODIFY_SCOPE,
    // Address suggestions from Google Contacts (saved and "other"
    // contacts), read-only. Accounts that signed in before these were
    // asked for simply go without until they sign in again.
    "https://www.googleapis.com/auth/contacts.readonly",
    "https://www.googleapis.com/auth/contacts.other.readonly",
    // Answering meeting invitations through Google Calendar, as Gmail
    // does: read your events (and clashes) and set your answer. Only on
    // calendars you own (the app only uses the primary calendar).
    CALENDAR_SCOPE,
    // Gmail's settings: rules (filters), signatures, vacation responder
    // (Milestone 6). Asked for together with Calendar so each account
    // signs in again only once.
    GMAIL_SETTINGS_SCOPE,
];

pub const GMAIL_MODIFY_SCOPE: &str = "https://www.googleapis.com/auth/gmail.modify";
pub const CALENDAR_SCOPE: &str = "https://www.googleapis.com/auth/calendar.events.owned";
/// The broader calendar permission asked for before 2026-11-09 (events on
/// every calendar you can see, not only your own). No longer asked for:
/// Google's minimum-scopes check wants the narrowest one that works, and
/// the app only uses the primary calendar. Still counts as the Calendar
/// permission when an account granted it, so nobody has to sign in again.
pub const LEGACY_CALENDAR_SCOPE: &str = "https://www.googleapis.com/auth/calendar.events";
pub const GMAIL_SETTINGS_SCOPE: &str = "https://www.googleapis.com/auth/gmail.settings.basic";
pub const CONTACTS_SCOPE: &str = "https://www.googleapis.com/auth/contacts.readonly";

/// How long to wait for the user to finish in the browser.
pub const SIGN_IN_TIMEOUT: Duration = Duration::from_secs(300);

/// Tokens returned by Google's token endpoint.
#[derive(Debug, Clone)]
pub struct TokenResponse {
    pub access_token: String,
    pub expires_in: u64,
    pub refresh_token: Option<String>,
    /// The permissions this token carries, as Google reports them (Google
    /// always does, on sign-in and on every refresh).
    pub scopes: Option<Vec<String>>,
}

#[derive(Debug, Clone, Deserialize)]
pub struct UserInfo {
    pub sub: String,
    pub email: String,
    pub name: Option<String>,
    pub picture: Option<String>,
}

fn invalid_url(e: impl std::fmt::Display) -> CoreError {
    CoreError::Config(format!("invalid OAuth URL: {e}"))
}

/// A configured `oauth2` client: auth and token endpoints set, others not.
type GoogleClient = oauth2::Client<
    oauth2::basic::BasicErrorResponse,
    oauth2::basic::BasicTokenResponse,
    oauth2::basic::BasicTokenIntrospectionResponse,
    oauth2::StandardRevocableToken,
    oauth2::basic::BasicRevocationErrorResponse,
    oauth2::EndpointSet,
    oauth2::EndpointNotSet,
    oauth2::EndpointNotSet,
    oauth2::EndpointNotSet,
    oauth2::EndpointSet,
>;

/// The secret is set only for token requests: the consent page's address
/// doesn't carry it, so building that address doesn't copy it.
fn client(
    config: &OAuthClientConfig,
    redirect_uri: Option<&str>,
    with_secret: bool,
) -> Result<GoogleClient> {
    let mut client = BasicClient::new(ClientId::new(config.client_id.clone()))
        // Google's installed-app flow sends the client credentials in the
        // request body, not an Authorization header.
        .set_auth_type(oauth2::AuthType::RequestBody)
        .set_auth_uri(AuthUrl::new(config.auth_uri.clone()).map_err(invalid_url)?)
        .set_token_uri(TokenUrl::new(config.token_uri.clone()).map_err(invalid_url)?);
    if with_secret {
        client = client.set_client_secret(ClientSecret::new(config.client_secret.clone()));
    }
    if let Some(uri) = redirect_uri {
        client = client.set_redirect_uri(RedirectUrl::new(uri.to_string()).map_err(invalid_url)?);
    }
    Ok(client)
}

/// The HTTP client a token request for `config` goes through: the paid
/// client's secret goes only through `auth::pinned`, which trusts the
/// certificate authorities built into the app. Every other client keeps the
/// app's shared client, which trusts the operating system.
fn token_http(http: &reqwest::Client, config: &OAuthClientConfig) -> Result<reqwest::Client> {
    if !paid::is_paid(config) {
        return Ok(http.clone());
    }
    super::pinned::client()
}

/// Google's consent page URL for this sign-in.
pub fn authorization_url(
    config: &OAuthClientConfig,
    redirect_uri: &str,
    challenge: PkceCodeChallenge,
    state: &CsrfToken,
    login_hint: Option<&str>,
) -> Result<String> {
    let state = state.clone();
    let client = client(config, Some(redirect_uri), false)?;
    let mut request = client
        .authorize_url(move || state)
        .add_scopes(SCOPES.iter().map(|s| Scope::new((*s).to_string())))
        .set_pkce_challenge(challenge)
        // offline + consent so Google always returns a refresh token.
        .add_extra_param("access_type", "offline")
        .add_extra_param("prompt", "consent");
    if let Some(hint) = login_hint {
        request = request.add_extra_param("login_hint", hint);
    }
    Ok(request.url().0.into())
}

/// Lets `oauth2` send its requests through our shared `reqwest` client.
/// `untrusted`: the request stopped at a certificate from an authority the
/// client doesn't trust (`pinned::untrusted_certificate`).
#[derive(Debug, thiserror::Error)]
#[error("{message}")]
pub struct HttpError {
    message: String,
    untrusted: bool,
}

impl HttpError {
    fn new(message: String) -> Self {
        Self {
            message,
            untrusted: false,
        }
    }
}

type HttpFuture =
    Pin<Box<dyn Future<Output = std::result::Result<oauth2::HttpResponse, HttpError>> + Send>>;

fn send_with(http: &reqwest::Client) -> impl Fn(oauth2::HttpRequest) -> HttpFuture + '_ {
    move |request| {
        let http = http.clone();
        Box::pin(async move {
            let request =
                reqwest::Request::try_from(request).map_err(|e| HttpError::new(e.to_string()))?;
            let response = http.execute(request).await.map_err(|e| HttpError {
                untrusted: super::pinned::untrusted_certificate(&e),
                message: e.without_url().to_string(),
            })?;
            let mut builder = oauth2::http::Response::builder().status(response.status());
            for (name, value) in response.headers() {
                builder = builder.header(name, value);
            }
            let body = response
                .bytes()
                .await
                .map_err(|e| HttpError::new(e.without_url().to_string()))?;
            builder
                .body(body.to_vec())
                .map_err(|e| HttpError::new(e.to_string()))
        })
    }
}

fn convert(token: oauth2::basic::BasicTokenResponse) -> TokenResponse {
    TokenResponse {
        access_token: token.access_token().secret().clone(),
        expires_in: token.expires_in().map_or(3600, |d| d.as_secs()),
        refresh_token: token.refresh_token().map(|t| t.secret().clone()),
        scopes: token
            .scopes()
            .map(|s| s.iter().map(|scope| scope.to_string()).collect()),
    }
}

/// What a token request with the paid client says once Google no longer
/// accepts the secret built into this copy: it was rotated, and the old one
/// turned off (docs/PAID.md). A newer copy carries the new one.
pub const PAID_CLIENT_RETIRED: &str = concat!(
    "A ",
    env!("BRAND_NAME"),
    " update is required to keep signing in to Google."
);

/// Maps token-endpoint failures onto the app's error kinds, in fixed
/// words: the endpoint's description, an error code it made up and a
/// value the parser quotes all stay out, as this reaches the sync log
/// (code review R5-05). The standard OAuth code is kept. With the paid
/// client (`paid`), two failures say what to do instead: Google refusing
/// the client (its secret was turned off), and a certificate the paid
/// route's connection doesn't trust.
fn token_error(
    e: RequestTokenError<HttpError, oauth2::basic::BasicErrorResponse>,
    paid: bool,
) -> CoreError {
    match e {
        RequestTokenError::ServerResponse(resp)
            if paid && *resp.error() == BasicErrorResponseType::InvalidClient =>
        {
            CoreError::ClientRetired(PAID_CLIENT_RETIRED.into())
        }
        RequestTokenError::Request(e) if paid && e.untrusted => {
            CoreError::PaidRoute(super::pinned::UNTRUSTED_NETWORK.into())
        }
        RequestTokenError::ServerResponse(resp) => {
            let code = match resp.error() {
                BasicErrorResponseType::InvalidGrant => "invalid_grant",
                BasicErrorResponseType::InvalidClient => "invalid_client",
                BasicErrorResponseType::InvalidRequest => "invalid_request",
                BasicErrorResponseType::InvalidScope => "invalid_scope",
                BasicErrorResponseType::UnauthorizedClient => "unauthorized_client",
                BasicErrorResponseType::UnsupportedGrantType => "unsupported_grant_type",
                BasicErrorResponseType::Extension(_) => "other",
            };
            // invalid_grant = refresh token revoked/expired; sign in again.
            if *resp.error() == BasicErrorResponseType::InvalidGrant {
                CoreError::Auth(format!("Google refused the sign-in ({code})"))
            } else if *resp.error() == BasicErrorResponseType::InvalidClient {
                CoreError::Config(format!(
                    "Google doesn't recognize this OAuth client ({code}); check the client file"
                ))
            } else {
                CoreError::Config(format!("token request rejected ({code})"))
            }
        }
        RequestTokenError::Request(e) => CoreError::Network(e.to_string()),
        RequestTokenError::Parse(_, _) | RequestTokenError::Other(_) => {
            CoreError::Other("unexpected token response".into())
        }
    }
}

pub async fn exchange_code(
    http: &reqwest::Client,
    config: &OAuthClientConfig,
    code: &str,
    verifier: PkceCodeVerifier,
    redirect_uri: &str,
) -> Result<TokenResponse> {
    let http = token_http(http, config)?;
    let send = send_with(&http);
    client(config, Some(redirect_uri), true)?
        .exchange_code(AuthorizationCode::new(code.to_string()))
        .set_pkce_verifier(verifier)
        .request_async(&send)
        .await
        .map(convert)
        .map_err(|e| token_error(e, paid::is_paid(config)))
}

pub async fn refresh(
    http: &reqwest::Client,
    config: &OAuthClientConfig,
    refresh_token: &str,
) -> Result<TokenResponse> {
    let http = token_http(http, config)?;
    let send = send_with(&http);
    client(config, None, true)?
        .exchange_refresh_token(&RefreshToken::new(refresh_token.to_string()))
        .request_async(&send)
        .await
        .map(convert)
        .map_err(|e| refresh_error(e, paid::is_paid(config)))
}

/// A refresh adds one case to `token_error`. Google is reported to answer
/// `unauthorized_client` when the saved refresh token was issued to a
/// different OAuth client, as after the client file is replaced with
/// another project's (the code can also mean a client that may not use the
/// refresh grant, which a Desktop client always may). Signing in again with
/// the current client fixes the first case, so it counts as a sign-out
/// (`Auth`), which shows "Sign in again", rather than a setup error that
/// retries forever. During a code exchange the same code means the client
/// itself can't sign in, and stays `Config`.
fn refresh_error(
    e: RequestTokenError<HttpError, oauth2::basic::BasicErrorResponse>,
    paid: bool,
) -> CoreError {
    if let RequestTokenError::ServerResponse(resp) = &e {
        if *resp.error() == BasicErrorResponseType::UnauthorizedClient {
            return CoreError::Auth("Google refused the refresh (unauthorized_client)".into());
        }
    }
    token_error(e, paid)
}

/// Where a refresh token is given up when its account is removed. Always
/// Google's own HTTPS address: nothing a client file says can move it.
pub const GOOGLE_REVOKE_URI: &str = "https://oauth2.googleapis.com/revoke";

/// Tells Google, at `endpoint` (`GOOGLE_REVOKE_URI`; a stand-in in tests), to
/// end a refresh token's grant (the account was removed here). Google
/// answers 400 for a token that is already revoked or expired; that counts as
/// done. A network failure is an error for the caller to report, never to
/// retry in a loop. The token goes in the request body and nowhere else: no
/// error text carries it. It needs no client ID or secret, so it works
/// even when the client file is gone.
pub async fn revoke(http: &reqwest::Client, endpoint: &str, refresh_token: &str) -> Result<()> {
    let response = http
        .post(endpoint)
        .form(&[("token", refresh_token)])
        .timeout(Duration::from_secs(10))
        .send()
        .await
        .map_err(net_error)?;
    let status = response.status().as_u16();
    if response.status().is_success() || status == 400 {
        return Ok(());
    }
    Err(CoreError::Api {
        status,
        message: "Google didn't revoke the sign-in".into(),
    })
}

pub async fn user_info(
    http: &reqwest::Client,
    config: &OAuthClientConfig,
    access_token: &str,
) -> Result<UserInfo> {
    let response = http
        .get(&config.userinfo_uri)
        .bearer_auth(access_token)
        .send()
        .await
        .map_err(net_error)?;
    if !response.status().is_success() {
        return Err(CoreError::Api {
            status: response.status().as_u16(),
            message: "could not read Google profile".into(),
        });
    }
    response.json().await.map_err(net_error)
}

/// A started loopback listener, waiting for the redirect of Google, or of
/// another service signed in to the same way (`todoist`).
pub struct Loopback {
    listener: TcpListener,
    pub redirect_uri: String,
    /// The path the service redirects to.
    path: &'static str,
    /// Whose redirect it is, for errors.
    service: &'static str,
}

impl Loopback {
    /// For Google, whose redirect address has no path.
    pub async fn bind() -> Result<Self> {
        Self::bind_for("Google", "/").await
    }

    /// For `service`, which redirects to `path`.
    pub async fn bind_for(service: &'static str, path: &'static str) -> Result<Self> {
        let listener = TcpListener::bind("127.0.0.1:0")
            .await
            .map_err(|e| CoreError::Other(format!("could not open loopback port: {e}")))?;
        let port = listener
            .local_addr()
            .map_err(|e| CoreError::Other(e.to_string()))?
            .port();
        Ok(Self {
            listener,
            redirect_uri: format!("http://127.0.0.1:{port}{}", path.trim_end_matches('/')),
            path,
            service,
        })
    }

    /// Waits for the redirect carrying `state` and returns the auth code.
    /// Requests that don't match (favicon, stray connections) are ignored.
    pub async fn wait_for_code(self, expected_state: &str, timeout: Duration) -> Result<String> {
        tokio::time::timeout(timeout, async {
            loop {
                let (mut stream, _) = self
                    .listener
                    .accept()
                    .await
                    .map_err(|e| CoreError::Other(e.to_string()))?;
                let mut buf = vec![0u8; 8192];
                let n = stream.read(&mut buf).await.unwrap_or(0);
                let request = String::from_utf8_lossy(&buf[..n]);
                let outcome = parse_callback(&request, expected_state, self.path, self.service);
                let page = match &outcome {
                    Some(Ok(_)) => concat!(
                        "You're signed in. You can close this tab and return to ",
                        env!("BRAND_NAME"),
                        "."
                    ),
                    Some(Err(_)) => concat!(
                        "Sign-in did not complete. You can close this tab and try again in ",
                        env!("BRAND_NAME"),
                        "."
                    ),
                    None => "",
                };
                let status = if outcome.is_some() { "200 OK" } else { "404 Not Found" };
                let html = format!(
                    "<!doctype html><meta charset=utf-8><title>{}</title><body style=\"font-family:system-ui;margin:4rem;color:#333\"><p>{page}</p>",
                    crate::brand::NAME
                );
                let response = format!(
                    "HTTP/1.1 {status}\r\nContent-Type: text/html; charset=utf-8\r\nContent-Length: {}\r\nConnection: close\r\n\r\n{html}",
                    html.len()
                );
                let _ = stream.write_all(response.as_bytes()).await;
                let _ = stream.shutdown().await;
                if let Some(result) = outcome {
                    return result;
                }
            }
        })
        .await
        .map_err(|_| CoreError::Auth("sign-in timed out".into()))?
    }
}

/// `None` if this request isn't the OAuth callback; otherwise the code or
/// the reason it failed.
fn parse_callback(
    request: &str,
    expected_state: &str,
    path: &str,
    service: &str,
) -> Option<Result<String>> {
    let target = request.lines().next()?.split_whitespace().nth(1)?;
    let url = url::Url::parse(&format!("http://127.0.0.1{target}")).ok()?;
    if url.path() != path {
        return None;
    }
    let get = |k: &str| {
        url.query_pairs()
            .find(|(key, _)| key == k)
            .map(|(_, v)| v.into_owned())
    };
    let state = get("state")?;
    if state != expected_state {
        return Some(Err(CoreError::Auth(
            "sign-in response did not match (state mismatch)".into(),
        )));
    }
    if let Some(error) = get("error") {
        return Some(Err(CoreError::Auth(format!("{service} returned: {error}"))));
    }
    Some(get("code").ok_or_else(|| CoreError::Auth("no authorization code".into())))
}

/// Google's permissions screen starts with every box empty and lets a
/// person press Continue that way, which signs in an account that can't
/// read mail (it then fails with a raw "insufficient authentication
/// scopes"). Refuses such a sign-in, in plain words. The other
/// permissions (contacts, calendar, settings) are optional: an account
/// without them works, and says what it's missing. When Google doesn't
/// report the permissions at all, the sync finds out.
pub fn require_mail_permission(scopes: Option<&[String]>) -> Result<()> {
    match scopes {
        Some(granted) if !granted.iter().any(|s| s == GMAIL_MODIFY_SCOPE) => {
            Err(CoreError::MissingMailPermission(format!(
                "{} wasn't given permission to read your mail. Sign in again, and tick \
                 \"Select all\" on Google's permissions screen.",
                crate::brand::NAME
            )))
        }
        _ => Ok(()),
    }
}

/// Result of a completed sign-in.
pub struct SignedIn {
    pub user: UserInfo,
    pub refresh_token: String,
    pub access_token: String,
    pub expires_in: u64,
    pub scopes: Option<Vec<String>>,
}

/// Runs the whole browser sign-in. `open_browser` is given the consent URL.
/// If `cancel` completes first (the user gave up, e.g. closed the tab, which
/// the app can't detect), returns `CoreError::Cancelled` and closes the
/// loopback port.
pub async fn sign_in(
    http: &reqwest::Client,
    config: &OAuthClientConfig,
    login_hint: Option<&str>,
    open_browser: impl FnOnce(&str) -> Result<()>,
    cancel: impl Future<Output = ()>,
) -> Result<SignedIn> {
    tokio::select! {
        result = sign_in_inner(http, config, login_hint, open_browser) => result,
        _ = cancel => Err(CoreError::Cancelled),
    }
}

async fn sign_in_inner(
    http: &reqwest::Client,
    config: &OAuthClientConfig,
    login_hint: Option<&str>,
    open_browser: impl FnOnce(&str) -> Result<()>,
) -> Result<SignedIn> {
    let loopback = Loopback::bind().await?;
    let (challenge, verifier) = PkceCodeChallenge::new_random_sha256();
    let state = CsrfToken::new_random();
    let redirect_uri = loopback.redirect_uri.clone();
    open_browser(&authorization_url(
        config,
        &redirect_uri,
        challenge,
        &state,
        login_hint,
    )?)?;
    let code = loopback
        .wait_for_code(state.secret(), SIGN_IN_TIMEOUT)
        .await?;
    let tokens = exchange_code(http, config, &code, verifier, &redirect_uri).await?;
    // Before anything is saved: no half-added account that can't sync.
    require_mail_permission(tokens.scopes.as_deref())?;
    let refresh_token = tokens
        .refresh_token
        .clone()
        .ok_or_else(|| CoreError::Auth("Google did not return a refresh token".into()))?;
    let user = user_info(http, config, &tokens.access_token).await?;
    Ok(SignedIn {
        user,
        refresh_token,
        access_token: tokens.access_token,
        expires_in: tokens.expires_in,
        scopes: tokens.scopes,
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn pkce_matches_rfc_7636_example() {
        // Checks the library computes S256 challenges as the RFC specifies.
        let verifier = PkceCodeVerifier::new("dBjftJeZ4CVP-mB92K27uhbUJU1p1r_wW1gFWFOEjXk".into());
        let challenge = PkceCodeChallenge::from_code_verifier_sha256(&verifier);
        assert_eq!(
            challenge.as_str(),
            "E9Melhoa2OwvFrEMTJguCHaoeK1t8URWbuGJSstw-cM"
        );
        assert_eq!(challenge.method().as_str(), "S256");
    }

    #[test]
    fn a_sign_in_without_the_mail_permission_is_refused_plainly() {
        let basic: Vec<String> = ["openid", "email", "profile"].map(String::from).to_vec();
        let err = require_mail_permission(Some(&basic)).unwrap_err();
        assert_eq!(err.kind(), "missing_mail_permission");
        assert!(err.to_string().contains("Select all"));
        assert!(require_mail_permission(Some(&[])).is_err());
        let mut with_mail = basic.clone();
        with_mail.push(GMAIL_MODIFY_SCOPE.into());
        assert!(require_mail_permission(Some(&with_mail)).is_ok());
        // Contacts, calendar and settings are optional.
        assert!(require_mail_permission(None).is_ok());
    }

    #[test]
    fn compose_is_not_asked_for_because_modify_covers_it() {
        assert!(SCOPES.contains(&GMAIL_MODIFY_SCOPE));
        assert!(!SCOPES.iter().any(|s| s.ends_with("gmail.compose")));
        assert_eq!(SCOPES.len(), 8);
    }

    #[test]
    fn calendar_is_asked_for_only_on_calendars_you_own() {
        assert!(SCOPES.contains(&CALENDAR_SCOPE));
        assert!(CALENDAR_SCOPE.ends_with("/calendar.events.owned"));
        assert!(!SCOPES.contains(&LEGACY_CALENDAR_SCOPE));
    }

    #[test]
    fn auth_url_carries_pkce_state_and_scopes() {
        let config = OAuthClientConfig::google("cid".into(), "secret".into());
        let (challenge, _) = PkceCodeChallenge::new_random_sha256();
        let expected_challenge = challenge.as_str().to_string();
        let state = CsrfToken::new("st".into());
        let url = authorization_url(
            &config,
            "http://127.0.0.1:5555",
            challenge,
            &state,
            Some("me@gmail.com"),
        )
        .unwrap();
        let parsed = url::Url::parse(&url).unwrap();
        let q: std::collections::HashMap<_, _> = parsed.query_pairs().into_owned().collect();
        assert_eq!(q["code_challenge"], expected_challenge);
        assert_eq!(q["code_challenge_method"], "S256");
        assert_eq!(q["state"], "st");
        assert_eq!(q["redirect_uri"], "http://127.0.0.1:5555");
        assert_eq!(q["response_type"], "code");
        assert!(q["scope"].contains("gmail.modify") && q["scope"].contains("openid"));
        // The calendar permission asked for is the narrow one, not the broader
        // one an earlier version asked for (compared as whole scopes).
        let asked: Vec<&str> = q["scope"].split(' ').collect();
        assert!(asked.contains(&CALENDAR_SCOPE));
        assert!(!asked.contains(&LEGACY_CALENDAR_SCOPE));
        assert_eq!(q["access_type"], "offline");
        assert_eq!(q["login_hint"], "me@gmail.com");
        assert!(
            !url.contains("secret"),
            "the client secret never goes in the browser URL"
        );
    }

    #[test]
    fn callback_parsing() {
        let ok = parse_callback("GET /?state=s&code=abc HTTP/1.1\r\n", "s", "/", "Google")
            .unwrap()
            .unwrap();
        assert_eq!(ok, "abc");
        assert!(parse_callback("GET /favicon.ico HTTP/1.1\r\n", "s", "/", "Google").is_none());
        assert!(
            parse_callback("GET /?state=evil&code=abc HTTP/1.1\r\n", "s", "/", "Google")
                .unwrap()
                .is_err()
        );
        assert!(parse_callback(
            "GET /?state=s&error=access_denied HTTP/1.1\r\n",
            "s",
            "/",
            "Google"
        )
        .unwrap()
        .is_err());
    }

    #[test]
    fn a_callback_counts_only_at_its_own_path() {
        let at = |target: &str| {
            parse_callback(
                &format!("GET {target} HTTP/1.1\r\n"),
                "s",
                "/callback",
                "Todoist",
            )
        };
        assert_eq!(at("/callback?state=s&code=abc").unwrap().unwrap(), "abc");
        assert!(at("/?state=s&code=abc").is_none());
        let refused = at("/callback?state=s&error=access_denied").unwrap();
        assert_eq!(
            refused.unwrap_err().to_string(),
            "sign-in required: Todoist returned: access_denied"
        );
    }

    #[tokio::test]
    async fn cancelling_stops_waiting_and_closes_the_port() {
        let config = OAuthClientConfig::google("cid".into(), "secret".into());
        let (url_tx, url_rx) = tokio::sync::oneshot::channel::<String>();
        let (cancel_tx, cancel_rx) = tokio::sync::oneshot::channel::<()>();
        let http = reqwest::Client::new();
        let task = tokio::spawn(async move {
            sign_in(
                &http,
                &config,
                None,
                |url| {
                    let _ = url_tx.send(url.to_string());
                    Ok(())
                },
                async {
                    let _ = cancel_rx.await;
                },
            )
            .await
        });
        // The browser "opened"; find the loopback port from the redirect URI.
        let url = url_rx.await.unwrap();
        let parsed = url::Url::parse(&url).unwrap();
        let redirect = parsed
            .query_pairs()
            .find(|(k, _)| k == "redirect_uri")
            .unwrap()
            .1
            .into_owned();
        cancel_tx.send(()).unwrap();
        let result = tokio::time::timeout(Duration::from_secs(5), task)
            .await
            .unwrap()
            .unwrap();
        assert!(matches!(result, Err(CoreError::Cancelled)));
        // Nothing is listening for Google's redirect any more.
        assert!(reqwest::Client::new().get(&redirect).send().await.is_err());
    }

    #[tokio::test]
    async fn loopback_receives_code_and_ignores_strays() {
        let lb = Loopback::bind().await.unwrap();
        let addr = lb.redirect_uri.trim_start_matches("http://").to_string();
        let wait = tokio::spawn(lb.wait_for_code("st", Duration::from_secs(5)));
        let http = reqwest::Client::new();
        let stray = http
            .get(format!("http://{addr}/favicon.ico"))
            .send()
            .await
            .unwrap();
        assert_eq!(stray.status(), 404);
        let page = http
            .get(format!("http://{addr}/?state=st&code=the-code"))
            .send()
            .await
            .unwrap();
        assert!(page.text().await.unwrap().contains("signed in"));
        assert_eq!(wait.await.unwrap().unwrap(), "the-code");
    }

    /// A token endpoint over real TLS, with a certificate from an authority
    /// made for the test. It answers `/redirect` with a 307 to `/token`, and
    /// every other request with a token. It keeps what it read, decrypted,
    /// and counts the connections whose TLS handshake failed.
    struct TokenServer {
        port: u16,
        ca: Vec<u8>,
        read: std::sync::Arc<std::sync::Mutex<Vec<u8>>>,
        refused: std::sync::Arc<std::sync::atomic::AtomicUsize>,
    }

    async fn token_server() -> TokenServer {
        use rcgen::{BasicConstraints, CertificateParams, CertifiedIssuer, IsCa, KeyPair};
        use rustls::pki_types::{PrivateKeyDer, PrivatePkcs8KeyDer};
        let mut ca_params = CertificateParams::new(Vec::<String>::new()).unwrap();
        ca_params.is_ca = IsCa::Ca(BasicConstraints::Unconstrained);
        let ca = CertifiedIssuer::self_signed(ca_params, KeyPair::generate().unwrap()).unwrap();
        let leaf_key = KeyPair::generate().unwrap();
        let leaf = CertificateParams::new(vec!["localhost".to_string()])
            .unwrap()
            .signed_by(&leaf_key, &ca)
            .unwrap();
        let config = rustls::ServerConfig::builder_with_provider(std::sync::Arc::new(
            rustls::crypto::aws_lc_rs::default_provider(),
        ))
        .with_safe_default_protocol_versions()
        .unwrap()
        .with_no_client_auth()
        .with_single_cert(
            vec![leaf.der().clone()],
            PrivateKeyDer::Pkcs8(PrivatePkcs8KeyDer::from(leaf_key.serialize_der())),
        )
        .unwrap();
        let acceptor = tokio_rustls::TlsAcceptor::from(std::sync::Arc::new(config));
        let listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
        let port = listener.local_addr().unwrap().port();
        let read = std::sync::Arc::new(std::sync::Mutex::new(Vec::new()));
        let record = read.clone();
        let refused = std::sync::Arc::new(std::sync::atomic::AtomicUsize::new(0));
        let count = refused.clone();
        tokio::spawn(async move {
            while let Ok((tcp, _)) = listener.accept().await {
                let Ok(mut tls) = acceptor.accept(tcp).await else {
                    count.fetch_add(1, std::sync::atomic::Ordering::SeqCst);
                    continue;
                };
                // The whole request: headers, then the body's length.
                let mut request = Vec::new();
                let mut buf = [0u8; 4096];
                loop {
                    let n = tls.read(&mut buf).await.unwrap_or(0);
                    request.extend_from_slice(&buf[..n]);
                    let text = String::from_utf8_lossy(&request).to_string();
                    let complete = text.split_once("\r\n\r\n").is_some_and(|(head, body)| {
                        let length = head
                            .lines()
                            .find_map(|l| {
                                l.to_ascii_lowercase()
                                    .strip_prefix("content-length:")
                                    .map(|v| v.trim().parse::<usize>().unwrap_or(0))
                            })
                            .unwrap_or(0);
                        body.len() >= length
                    });
                    if n == 0 || complete {
                        break;
                    }
                }
                record.lock().unwrap().extend_from_slice(&request);
                let response = if request.starts_with(b"POST /redirect ") {
                    "HTTP/1.1 307 Temporary Redirect\r\nLocation: /token\r\n\
                     Content-Length: 0\r\nConnection: close\r\n\r\n"
                        .to_string()
                } else {
                    let body = r#"{"access_token":"at","expires_in":3600,"token_type":"Bearer"}"#;
                    format!(
                        "HTTP/1.1 200 OK\r\nContent-Type: application/json\r\n\
                     Content-Length: {}\r\nConnection: close\r\n\r\n{body}",
                        body.len()
                    )
                };
                let _ = tls.write_all(response.as_bytes()).await;
                let _ = tls.shutdown().await;
            }
        });
        TokenServer {
            port,
            ca: ca.der().to_vec(),
            read,
            refused,
        }
    }

    /// Someone adds their own certificate authority to the computer, to read
    /// the app's traffic through a proxy. The app's shared client trusts it,
    /// as the operating system does. Here the shared client trusts only the
    /// test's authority: merging it into the system's trust instead goes
    /// through Windows' own checks, which refuse the test's certificate.
    /// The paid client's token requests ignore the shared client's trust,
    /// so its secret never reaches that server; every other client's still
    /// do.
    #[tokio::test]
    async fn the_paid_clients_token_requests_ignore_authorities_added_to_the_computer() {
        let server = token_server().await;
        let http = reqwest::Client::builder()
            .tls_certs_only([reqwest::Certificate::from_der(&server.ca).unwrap()])
            .build()
            .unwrap();
        let config = |secret: &str| {
            let mut c = OAuthClientConfig::google("cid".into(), secret.into());
            c.token_uri = format!("https://localhost:{}/token", server.port);
            c
        };

        let own = config("own-secret");
        let tokens = refresh(&http, &own, "rt").await.unwrap();
        assert_eq!(tokens.access_token, "at");
        let read = String::from_utf8_lossy(&server.read.lock().unwrap()).to_string();
        assert!(
            read.contains("own-secret"),
            "the stand-in reads what it's sent"
        );

        let mut paid_config = config("paid-secret");
        paid_config.name = paid::PAID_CLIENT.into();
        // Stopped at the certificate, it says why (a network that inspects
        // secure connections looks just like this to the app).
        let err = refresh(&http, &paid_config, "rt").await.unwrap_err();
        assert_eq!(err.kind(), "paid_route");
        assert_eq!(err.to_string(), super::super::pinned::UNTRUSTED_NETWORK);
        let (challenge, verifier) = PkceCodeChallenge::new_random_sha256();
        drop(challenge);
        let err = exchange_code(
            &http,
            &paid_config,
            "code",
            verifier,
            "http://127.0.0.1:5555",
        )
        .await
        .unwrap_err();
        assert_eq!(err.kind(), "paid_route");
        let read = String::from_utf8_lossy(&server.read.lock().unwrap()).to_string();
        assert!(!read.contains("paid-secret"), "the paid secret was sent");
        // Both reached the stand-in and stopped at its certificate. The
        // stand-in counts a refusal on its own task, which may run after the
        // request has returned, so wait for the count (capped).
        let refused = || server.refused.load(std::sync::atomic::Ordering::SeqCst);
        for _ in 0..500 {
            if refused() >= 2 {
                break;
            }
            tokio::task::yield_now().await;
            tokio::time::sleep(std::time::Duration::from_millis(5)).await;
        }
        assert_eq!(
            refused(),
            2,
            "both paid requests stopped at the certificate"
        );
    }

    /// Only the paid route says the network is to blame: another client
    /// stopped at a certificate the computer doesn't trust is a plain
    /// network error, as before. Polar's requests, on the paid route's
    /// connection, say why too.
    #[tokio::test]
    async fn an_untrusted_certificate_names_the_network_only_on_the_paid_route() {
        let server = token_server().await;
        // Trusts the computer's authorities, which don't include the test's.
        let http = reqwest::Client::new();
        let mut own = OAuthClientConfig::google("cid".into(), "own-secret".into());
        own.token_uri = format!("https://localhost:{}/token", server.port);
        let err = refresh(&http, &own, "rt").await.unwrap_err();
        assert_eq!(err.kind(), "network");

        // Polar's requests go through the same mapping.
        let pinned = super::super::pinned::client().unwrap();
        let polar = crate::license::Endpoint {
            api: format!("https://localhost:{}", server.port),
            organization_id: "00000000-0000-4000-8000-000000000000".into(),
        };
        let err = crate::license::polar::activate(&pinned, &polar, "KEY", "Mac")
            .await
            .unwrap_err();
        assert_eq!(err.kind(), "paid_route");

        // A certificate from a trusted authority, but for another name, isn't
        // the network's doing: a plain network error.
        let trusted =
            super::super::pinned::with_roots(vec![
                reqwest::Certificate::from_der(&server.ca).unwrap()
            ])
            .unwrap();
        let err = trusted
            .post(format!("https://127.0.0.1:{}/token", server.port))
            .send()
            .await
            .map_err(super::super::pinned::net_error)
            .unwrap_err();
        assert_eq!(err.kind(), "network");
    }

    /// Google answers `invalid_client` when it no longer accepts a client's
    /// secret. With the paid client that means this copy carries one that
    /// was turned off, so it says to update; elsewhere it's the client
    /// file, as before.
    #[test]
    fn a_refused_paid_client_asks_for_an_update() {
        let refused = || {
            RequestTokenError::ServerResponse(oauth2::basic::BasicErrorResponse::new(
                BasicErrorResponseType::InvalidClient,
                None,
                None,
            ))
        };
        let err = refresh_error(refused(), true);
        assert_eq!(err.kind(), "client_retired");
        assert_eq!(err.to_string(), PAID_CLIENT_RETIRED);
        assert_eq!(token_error(refused(), true).kind(), "client_retired");
        assert_eq!(refresh_error(refused(), false).kind(), "config");
        assert_eq!(token_error(refused(), false).kind(), "config");
    }

    /// A redirect would send the request's body, secret included, wherever
    /// it points, so the paid client's connection follows none. Checked
    /// with the test's authority as the only one trusted, where a redirect
    /// to `/token` would otherwise succeed.
    #[tokio::test]
    async fn the_paid_clients_connection_follows_no_redirect() {
        let server = token_server().await;
        let http =
            super::super::pinned::with_roots(vec![
                reqwest::Certificate::from_der(&server.ca).unwrap()
            ])
            .unwrap();
        let url = |path: &str| format!("https://localhost:{}/{path}", server.port);
        let answer = http.post(url("token")).body("x").send().await.unwrap();
        assert_eq!(answer.status(), 200, "the test's authority is trusted");
        let answer = http.post(url("redirect")).body("x").send().await.unwrap();
        assert_eq!(answer.status(), 307, "the redirect was followed");
    }
}
