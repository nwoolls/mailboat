//! Todoist: signing in, and adding a task. Nothing else, since the only
//! permission asked for is `task:add`: the app can't read, change or delete
//! anything in someone's Todoist (owner, 2026-12-27).
//!
//! The sign-in is OAuth in the browser with PKCE, as Google's is, but with
//! no app registered at Todoist and no secret: the client ID is the address
//! of a file on the app's website that says what the app is
//! (`website/oauth/todoist.json`, a client ID metadata document). Todoist
//! replaces the refresh token each time it's used, and using an old one
//! again signs the person out everywhere, so refreshes run one at a time and
//! the new one is saved before the access token is used. The refresh token
//! is in the keychain; the access token (an hour long) stays in memory.
//!
//! Adding has no way to say "the same task as before", so a request that may
//! have arrived is `CoreError::MaybeSent`, and never sent again on its own.

use std::future::Future;
use std::sync::Arc;
use std::time::{Duration, Instant};

use oauth2::{CsrfToken, PkceCodeChallenge};
use serde::Deserialize;

use crate::auth::oauth::{Loopback, SIGN_IN_TIMEOUT};
use crate::auth::tokens::SecretStore;
use crate::error::{CoreError, Result};

/// The app's own page on its website, which Todoist reads. Never moves: it
/// is what the people who signed in allowed.
pub const CLIENT_ID: &str = concat!(env!("BRAND_WEBSITE"), "/oauth/todoist.json");
const SCOPE: &str = "task:add";
/// As `redirect_uris` in that file says (any port on this computer).
const REDIRECT_PATH: &str = "/callback";

/// The keychain's name for the refresh token.
pub const REFRESH_TOKEN_KEY: &str = "todoist-refresh";

/// The longest title and notes Todoist takes, in characters.
pub const MAX_TITLE: usize = 500;
pub const MAX_NOTES: usize = 16_000;

const TIMEOUT: Duration = Duration::from_secs(20);
/// Refresh this long before the token's end.
const EXPIRY_MARGIN: Duration = Duration::from_secs(120);

const SIGNED_OUT: &str = "Todoist signed the app out. Connect it again in Settings → Integrations.";
const REFUSED_SIGN_IN: &str =
    "Todoist refused the sign-in. If it keeps doing so, connect it again in Settings → Integrations.";
const UNREACHABLE: &str = "Couldn’t reach Todoist.";
const MAYBE_ADDED: &str =
    "Todoist didn’t answer, so the task may have been added. Check there before trying again.";

/// Todoist's addresses (a stand-in's in tests).
#[derive(Debug, Clone)]
pub struct Endpoints {
    pub authorize: String,
    pub token: String,
    pub tasks: String,
}

impl Default for Endpoints {
    fn default() -> Self {
        Self {
            authorize: "https://app.todoist.com/oauth/authorize".into(),
            token: "https://api.todoist.com/oauth/access_token".into(),
            tasks: "https://api.todoist.com/api/v1/tasks".into(),
        }
    }
}

struct Session {
    access_token: String,
    expires_at: Instant,
}

#[derive(Default)]
struct SignIn {
    session: Option<Session>,
    /// A refresh token the keychain wouldn't take, used from here until the
    /// app quits rather than lost.
    unsaved: Option<String>,
}

/// The connection to one person's Todoist.
pub struct Todoist {
    http: reqwest::Client,
    secrets: Arc<dyn SecretStore>,
    endpoints: Endpoints,
    /// Held through a refresh, so there is only ever one.
    sign_in: tokio::sync::Mutex<SignIn>,
}

#[derive(Deserialize)]
struct Tokens {
    access_token: String,
    refresh_token: Option<String>,
    expires_in: Option<u64>,
}

#[derive(Deserialize)]
struct AddedTask {
    id: Option<String>,
}

/// Where a task opens in the browser. `None` for an ID that isn't one of
/// Todoist's (letters and digits), which never becomes part of an address.
pub fn task_url(id: &str) -> Option<String> {
    let ok = !id.is_empty() && id.len() <= 64 && id.bytes().all(|b| b.is_ascii_alphanumeric());
    ok.then(|| format!("https://app.todoist.com/app/task/{id}"))
}

impl Todoist {
    pub fn new(http: reqwest::Client, secrets: Arc<dyn SecretStore>) -> Self {
        Self::with_endpoints(http, secrets, Endpoints::default())
    }

    pub fn with_endpoints(
        http: reqwest::Client,
        secrets: Arc<dyn SecretStore>,
        endpoints: Endpoints,
    ) -> Self {
        Self {
            http,
            secrets,
            endpoints,
            sign_in: tokio::sync::Mutex::default(),
        }
    }

    /// Signs in through the browser. Closed or refused there, or `cancel`
    /// done first, is `CoreError::Cancelled`.
    pub async fn connect(
        &self,
        open_browser: impl FnOnce(&str) -> Result<()>,
        cancel: impl Future<Output = ()>,
    ) -> Result<()> {
        let tokens = tokio::select! {
            tokens = self.ask_in_browser(open_browser) => tokens?,
            _ = cancel => return Err(CoreError::Cancelled),
        };
        let refresh = tokens
            .refresh_token
            .as_deref()
            .ok_or_else(|| CoreError::TaskApp("Todoist didn’t finish signing in.".into()))?;
        let mut sign_in = self.sign_in.lock().await;
        self.secrets.set(REFRESH_TOKEN_KEY, refresh)?;
        *sign_in = SignIn {
            session: Some(session(&tokens)),
            unsaved: None,
        };
        Ok(())
    }

    async fn ask_in_browser(
        &self,
        open_browser: impl FnOnce(&str) -> Result<()>,
    ) -> Result<Tokens> {
        let loopback = Loopback::bind_for("Todoist", REDIRECT_PATH).await?;
        let (challenge, verifier) = PkceCodeChallenge::new_random_sha256();
        let state = CsrfToken::new_random();
        let redirect_uri = loopback.redirect_uri.clone();
        let page = url::Url::parse_with_params(
            &self.endpoints.authorize,
            [
                ("client_id", CLIENT_ID),
                ("scope", SCOPE),
                ("state", state.secret()),
                ("response_type", "code"),
                ("redirect_uri", &redirect_uri),
                ("code_challenge", challenge.as_str()),
                ("code_challenge_method", "S256"),
            ],
        )
        .map_err(|e| CoreError::Config(format!("invalid OAuth URL: {e}")))?;
        open_browser(page.as_str())?;
        let code = loopback
            .wait_for_code(state.secret(), SIGN_IN_TIMEOUT)
            .await
            .map_err(|e| match e {
                // Cancel pressed on Todoist's page.
                CoreError::Auth(m) if m.ends_with("access_denied") => CoreError::Cancelled,
                CoreError::Auth(_) => {
                    CoreError::TaskApp("Signing in to Todoist didn’t finish.".into())
                }
                e => e,
            })?;
        self.ask_for_tokens(&[
            ("client_id", CLIENT_ID),
            ("grant_type", "authorization_code"),
            ("code", &code),
            ("redirect_uri", &redirect_uri),
            ("code_verifier", verifier.secret()),
        ])
        .await
    }

    /// Forgets the sign-in. Todoist has no way for an app without a secret
    /// to end it there; the person can, in Todoist's own settings.
    pub async fn disconnect(&self) -> Result<()> {
        let mut sign_in = self.sign_in.lock().await;
        self.secrets.delete(REFRESH_TOKEN_KEY)?;
        *sign_in = SignIn::default();
        Ok(())
    }

    /// A token request. `TaskAppSignedOut`: Todoist refused the code or
    /// the refresh token itself.
    async fn ask_for_tokens(&self, form: &[(&str, &str)]) -> Result<Tokens> {
        let send = || async {
            let response = self
                .http
                .post(&self.endpoints.token)
                .timeout(TIMEOUT)
                .form(form)
                .send()
                .await?;
            let status = response.status().as_u16();
            Ok::<_, reqwest::Error>((status, response.bytes().await?))
        };
        let mut answer = send().await;
        if answer.as_ref().is_err_and(|e| !e.is_connect()) {
            // It may have arrived (its answer can break off halfway) and
            // used the refresh token up. Todoist
            // takes the same one again for a minute, and only then.
            answer = send().await;
        }
        let (status, body) = answer.map_err(|_| CoreError::TaskApp(UNREACHABLE.into()))?;
        match status {
            200..=299 => {
                serde_json::from_slice(&body).map_err(|_| CoreError::TaskApp(UNREACHABLE.into()))
            }
            400 | 401 | 403 => {
                #[derive(Deserialize)]
                struct Refusal {
                    error: Option<String>,
                }
                let refusal = serde_json::from_slice::<Refusal>(&body)
                    .ok()
                    .and_then(|r| r.error);
                Err(if refusal.as_deref() == Some("invalid_grant") {
                    CoreError::TaskAppSignedOut(SIGNED_OUT.into())
                } else {
                    // Not about this sign-in, such as Todoist unable to read
                    // the app's file just now: the sign-in is kept.
                    CoreError::TaskApp(REFUSED_SIGN_IN.into())
                })
            }
            _ => Err(refused(status)),
        }
    }

    /// An access token, refreshed when the last one is over. `stale`: one
    /// Todoist just refused, so not that one.
    async fn access_token(&self, stale: Option<&str>) -> Result<String> {
        let mut sign_in = self.sign_in.lock().await;
        if let Some(s) = &sign_in.session {
            if stale != Some(s.access_token.as_str())
                && s.expires_at > Instant::now() + EXPIRY_MARGIN
            {
                return Ok(s.access_token.clone());
            }
        }
        sign_in.session = None;
        let saved = match sign_in.unsaved.clone() {
            Some(token) => Some(token),
            None => self.secrets.get(REFRESH_TOKEN_KEY)?,
        };
        let refresh = saved.ok_or_else(|| CoreError::TaskAppSignedOut(SIGNED_OUT.into()))?;
        let tokens = match self
            .ask_for_tokens(&[
                ("client_id", CLIENT_ID),
                ("grant_type", "refresh_token"),
                ("refresh_token", &refresh),
            ])
            .await
        {
            Ok(tokens) => tokens,
            Err(e) => {
                if matches!(e, CoreError::TaskAppSignedOut(_)) {
                    sign_in.unsaved = None;
                    let _ = self.secrets.delete(REFRESH_TOKEN_KEY);
                }
                return Err(e);
            }
        };
        // Before anything else: the one just used no longer works.
        if let Some(next) = &tokens.refresh_token {
            sign_in.unsaved = None;
            if self.secrets.set(REFRESH_TOKEN_KEY, next).is_err() {
                sign_in.unsaved = Some(next.clone());
                // Used up, so it mustn't be tried at the next start.
                let _ = self.secrets.delete(REFRESH_TOKEN_KEY);
            }
        }
        sign_in.session = Some(session(&tokens));
        Ok(tokens.access_token)
    }

    /// Adds a task to the Inbox, and returns Todoist's ID for it (`None` if
    /// its answer didn't say). `due` is `YYYY-MM-DD`.
    pub async fn add(&self, title: &str, notes: &str, due: Option<&str>) -> Result<Option<String>> {
        let mut task = serde_json::json!({ "content": title, "description": notes });
        if let Some(due) = due {
            task["due_date"] = due.into();
        }
        let token = self.access_token(None).await?;
        let mut response = self.post_task(&token, &task).await?;
        if response.status().as_u16() == 401 {
            // Ended early at Todoist's end: once more with a new one.
            let token = self.access_token(Some(&token)).await?;
            response = self.post_task(&token, &task).await?;
        }
        match response.status().as_u16() {
            200..=299 => Ok(response.json::<AddedTask>().await.ok().and_then(|t| t.id)),
            401 | 403 => Err(CoreError::TaskAppSignedOut(SIGNED_OUT.into())),
            // An error of Todoist's own may come after it saved the task.
            500.. => Err(CoreError::MaybeSent(MAYBE_ADDED.into())),
            status => Err(refused(status)),
        }
    }

    async fn post_task(&self, token: &str, task: &serde_json::Value) -> Result<reqwest::Response> {
        self.http
            .post(&self.endpoints.tasks)
            .timeout(TIMEOUT)
            .bearer_auth(token)
            .json(task)
            .send()
            .await
            .map_err(|e| {
                if e.is_connect() || e.is_builder() {
                    CoreError::TaskApp(UNREACHABLE.into())
                } else {
                    CoreError::MaybeSent(MAYBE_ADDED.into())
                }
            })
    }
}

fn session(tokens: &Tokens) -> Session {
    Session {
        access_token: tokens.access_token.clone(),
        expires_at: Instant::now() + Duration::from_secs(tokens.expires_in.unwrap_or(3600)),
    }
}

fn refused(status: u16) -> CoreError {
    CoreError::TaskApp(if status == 429 {
        "Todoist is getting too many requests. Try again in a minute.".into()
    } else {
        format!("Todoist didn’t take it (error {status}).")
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn only_todoists_own_ids_become_an_address() {
        assert_eq!(
            task_url("6X7rM8997g3RQmvh").as_deref(),
            Some("https://app.todoist.com/app/task/6X7rM8997g3RQmvh")
        );
        for bad in ["", "../x", "a b", "a?b=c", "é"] {
            assert_eq!(task_url(bad), None, "{bad}");
        }
    }

    /// The website's file must go on saying what the sign-in asks with.
    #[test]
    fn the_websites_file_matches_the_sign_in() {
        let file: serde_json::Value =
            serde_json::from_str(include_str!("../../../website/oauth/todoist.json")).unwrap();
        assert_eq!(file["client_id"], CLIENT_ID);
        assert_eq!(
            file["redirect_uris"],
            serde_json::json!([format!("http://127.0.0.1{REDIRECT_PATH}")])
        );
        assert_eq!(file["scope"], SCOPE);
    }
}
