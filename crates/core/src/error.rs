use thiserror::Error;

/// Every failure the core can report. `kind()` gives the UI a stable,
/// machine-readable category; the message is for humans, who see it after
/// what failed ("Couldn't translate: ..."). So a kind is named only where the
/// message would be unclear without it (`with_kind`).
#[derive(Debug, Error)]
pub enum CoreError {
    #[error("database error: {0}")]
    Db(#[from] rusqlite::Error),
    #[error("{}", with_kind("not found", .0))]
    NotFound(String),
    #[error("{0}")]
    Invalid(String),
    /// The account needs to sign in again (refresh token revoked or expired).
    #[error("{}", with_kind("sign-in required", .0))]
    Auth(String),
    /// Google asked us to slow down and retries were exhausted.
    #[error("rate limited by Google: {0}")]
    RateLimited(String),
    /// The stored historyId is too old; a full resync is required.
    #[error("history expired; full resync required")]
    HistoryExpired,
    #[error("network error: {0}")]
    Network(String),
    #[error("Google API error {status}: {message}")]
    Api { status: u16, message: String },
    #[error("{0}")]
    Config(String),
    #[error("keychain error: {0}")]
    Keychain(String),
    /// The user cancelled (e.g. closed sign-in). Not shown as an error.
    #[error("cancelled")]
    Cancelled,
    /// A sign-in that Google completed without the permission to read mail
    /// (its boxes start empty, and Continue works with none ticked). The
    /// message says what to do, for people.
    #[error("{0}")]
    MissingMailPermission(String),
    /// An AI provider failed or refused; the message says why, for people.
    #[error("{0}")]
    Ai(String),
    /// Sending broke off after the message was handed over, to Gmail
    /// (`GmailClient::send_message`) or an own mail server (`smtp`), or a task app stopped answering
    /// once it had the task (`todoist`): it may have gone, so it must not
    /// be sent again on its own. The message says so, for people.
    #[error("{0}")]
    MaybeSent(String),
    /// The paid option can't be used: no license on this computer, or it
    /// ended (`license`). The message is the app's own, for people.
    #[error("{0}")]
    License(String),
    /// The paid route can't sign in from here, for a reason a retry won't
    /// fix on its own: a network that inspects secure connections. The
    /// message is the app's own, for people.
    #[error("{0}")]
    PaidRoute(String),
    /// Google no longer accepts the paid client built into this copy of the
    /// app (its secret was rotated): only an update helps. The window offers
    /// it, and keeps messages being written on this computer meanwhile
    /// (`compose::kept`). The message is the app's own, for people.
    #[error("{0}")]
    ClientRetired(String),
    /// A task couldn't be added to the task app (`todoist`), and wasn't.
    /// The message is the app's own, for people.
    #[error("{0}")]
    TaskApp(String),
    /// The task app no longer takes this app's sign-in: it has to be
    /// connected again. The message is the app's own, for people.
    #[error("{0}")]
    TaskAppSignedOut(String),
    #[error("{0}")]
    Other(String),
}

/// "not found: thread 5", but "That template no longer exists." as it is: a
/// whole sentence was written for people and says it all.
fn with_kind(kind: &str, message: &str) -> String {
    if message.ends_with('.') {
        message.to_string()
    } else {
        format!("{kind}: {message}")
    }
}

impl CoreError {
    pub fn kind(&self) -> &'static str {
        match self {
            CoreError::Db(_) => "db",
            CoreError::NotFound(_) => "not_found",
            CoreError::Invalid(_) => "invalid",
            CoreError::Auth(_) => "auth",
            CoreError::RateLimited(_) => "rate_limited",
            CoreError::HistoryExpired => "history_expired",
            CoreError::Network(_) => "network",
            CoreError::Api { .. } => "api",
            CoreError::Config(_) => "config",
            CoreError::Keychain(_) => "keychain",
            CoreError::Cancelled => "cancelled",
            CoreError::MissingMailPermission(_) => "missing_mail_permission",
            CoreError::Ai(_) => "ai",
            CoreError::MaybeSent(_) => "maybe_sent",
            CoreError::License(_) => "license",
            CoreError::PaidRoute(_) => "paid_route",
            CoreError::ClientRetired(_) => "client_retired",
            CoreError::TaskApp(_) => "task_app",
            CoreError::TaskAppSignedOut(_) => "task_app_signed_out",
            CoreError::Other(_) => "other",
        }
    }

    /// The error as the sync log may show it. The log never carries what
    /// Google or the mail wrote: an API answer shows only its status (the
    /// retry lines already log Google's reason codes), and the errors that
    /// can hold free text (a 404's message among them) show only their
    /// kind. What stays whole is written by this app: database and
    /// keychain errors, a transport error (its URL already removed), fixed
    /// sign-in and rate-limit texts (reason codes only). The full message
    /// is for the person using the app, in the window.
    pub fn for_log(&self) -> String {
        match self {
            CoreError::Api { status, .. } => format!("Google API error {status}"),
            CoreError::NotFound(_)
            | CoreError::Invalid(_)
            | CoreError::Other(_)
            | CoreError::Ai(_) => format!("{} error", self.kind()),
            other => other.to_string(),
        }
    }

    /// Google refused because the account's sign-in lacks a permission
    /// (it signed in before the app asked for it).
    pub fn is_missing_scope(&self) -> bool {
        matches!(self, CoreError::Api { status: 403, message } if message.contains("insufficient"))
    }

    /// Whether something read on the side (the profile, contacts) should be
    /// tried again at its next chance: a failure that may pass, and the paid
    /// route stopping (a network that inspects secure connections, or the
    /// license), which ends once the person moves or renews.
    pub fn may_pass(&self) -> bool {
        self.is_transient()
            || matches!(
                self,
                CoreError::PaidRoute(_) | CoreError::ClientRetired(_) | CoreError::License(_)
            )
    }

    /// Errors worth retrying later with backoff (as opposed to needing the
    /// user to do something).
    pub fn is_transient(&self) -> bool {
        matches!(
            self,
            CoreError::RateLimited(_)
                | CoreError::Network(_)
                | CoreError::Api { status: 500.., .. }
        )
    }
}

impl From<serde_json::Error> for CoreError {
    fn from(e: serde_json::Error) -> Self {
        CoreError::Other(format!("json: {e}"))
    }
}

pub type Result<T> = std::result::Result<T, CoreError>;

#[cfg(test)]
mod tests {

    /// The profile and contacts are tried again after the paid route stops,
    /// since moving network or renewing ends it; mail sync shows the stop
    /// rather than retrying as if offline.
    #[test]
    fn the_paid_route_stopping_may_pass_but_is_not_transient() {
        for e in [
            CoreError::PaidRoute("x".into()),
            CoreError::ClientRetired("x".into()),
            CoreError::License("x".into()),
        ] {
            assert!(e.may_pass(), "{e:?}");
            assert!(!e.is_transient(), "{e:?}");
        }
        assert!(CoreError::Network("x".into()).may_pass());
        assert!(!CoreError::Auth("x".into()).may_pass());
    }
    use super::*;

    /// These follow "Couldn't translate: " and the like in the window.
    #[test]
    fn a_message_for_people_doesnt_start_with_its_kind() {
        for (e, shown) in [
            (
                CoreError::Invalid("That text is already in that language.".into()),
                "That text is already in that language.",
            ),
            (
                CoreError::Invalid("pause the import first".into()),
                "pause the import first",
            ),
            (
                CoreError::Config("couldn't find the Downloads folder".into()),
                "couldn't find the Downloads folder",
            ),
            (
                CoreError::NotFound("That template no longer exists.".into()),
                "That template no longer exists.",
            ),
            (
                CoreError::Auth("This account is off in Settings → Accounts.".into()),
                "This account is off in Settings → Accounts.",
            ),
            // Unclear alone, so these keep it.
            (
                CoreError::NotFound("thread 5".into()),
                "not found: thread 5",
            ),
            (
                CoreError::Auth("sign-in timed out".into()),
                "sign-in required: sign-in timed out",
            ),
        ] {
            assert_eq!(e.to_string(), shown);
        }
    }

    #[test]
    fn the_log_shows_an_api_answers_status_but_not_its_message() {
        let e = CoreError::Api {
            status: 400,
            message: "Invalid query from:ada@example.com [badRequest]".into(),
        };
        assert_eq!(e.for_log(), "Google API error 400");
    }

    #[test]
    fn free_text_errors_show_only_their_kind_and_fixed_ones_keep_their_text() {
        for e in [
            CoreError::Invalid("bad address ada@example.com".into()),
            // A Gmail 404's message, as the client builds it.
            CoreError::NotFound("No message ada@example.com madeupsecret".into()),
            CoreError::Other("made up text".into()),
            CoreError::Ai("made up answer".into()),
        ] {
            let line = e.for_log();
            assert!(
                !line.contains("example.com") && !line.contains("made up"),
                "{line}"
            );
        }
        assert_eq!(
            CoreError::Auth("sign-in timed out".into()).for_log(),
            "sign-in required: sign-in timed out"
        );
        assert_eq!(
            CoreError::RateLimited("[rateLimitExceeded]".into()).for_log(),
            "rate limited by Google: [rateLimitExceeded]"
        );
    }
}
