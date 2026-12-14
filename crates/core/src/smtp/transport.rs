//! The conversation with the mail server, through `lettre`'s SMTP client
//! (rustls, the system's certificate checks).
//!
//! It runs in two phases, so a failure can say whether the email went.
//! Connecting, encrypting and signing in come first: if they fail,
//! nothing was sent. Then the message itself: a refusal from the server
//! there is final too, and so is a connection that breaks or stops
//! answering before the email itself is written (`MAIL`, `RCPT`, `DATA`).
//! One that breaks or stops answering after it's written may have lost
//! only the server's "accepted", so the email may have gone. That case is never retried, here or by the caller, since a retry
//! could send it twice.

use std::net::Ipv4Addr;
use std::time::Duration;

use lettre::address::{Address as SmtpAddress, Envelope};
use lettre::transport::smtp::authentication::{Credentials, Mechanism};
use lettre::transport::smtp::client::{AsyncSmtpConnection, TlsParameters};
use lettre::transport::smtp::commands::{Data, Mail, Rcpt};
use lettre::transport::smtp::extension::{ClientId, Extension, MailBodyParameter, MailParameter};
use lettre::transport::smtp::response::Severity;

use super::Security;
use crate::error::{CoreError, Result};

/// How long the server may take over any one step (connecting, signing
/// in, each command, the email itself), so a server that stops answering
/// can't leave a send waiting.
pub const TIMEOUT: Duration = Duration::from_secs(60);

/// The name the app gives the server when it says hello (`EHLO`): the
/// loopback address, as a literal, rather than the computer's own name,
/// which the server would otherwise learn (and could write into the
/// message's headers).
const HELLO: ClientId = ClientId::Ipv4(Ipv4Addr::LOCALHOST);

/// Where to send, and how to sign in.
pub struct Server<'a> {
    pub host: &'a str,
    pub port: u16,
    pub security: Security,
    pub username: &'a str,
    pub password: &'a str,
}

/// The envelope: the From address, and every recipient (To, Cc and Bcc,
/// each once), which is what the server delivers to. Bcc recipients are
/// here and nowhere in the message the server gets.
pub fn envelope<'a>(from: &str, recipients: impl IntoIterator<Item = &'a str>) -> Result<Envelope> {
    let parse = |a: &str| -> Result<SmtpAddress> {
        a.parse()
            .map_err(|_| CoreError::Invalid(format!("“{a}” isn't a valid email address.")))
    };
    let mut to: Vec<SmtpAddress> = Vec::new();
    for r in recipients {
        let address = parse(r)?;
        let new: &str = address.as_ref();
        if !to
            .iter()
            .any(|t| AsRef::<str>::as_ref(t).eq_ignore_ascii_case(new))
        {
            to.push(address);
        }
    }
    Envelope::new(Some(parse(from)?), to)
        .map_err(|_| CoreError::Invalid("Add at least one recipient.".into()))
}

/// The message without its Bcc header (and the header's folded lines), for
/// the server: what it gets is what every recipient sees. Gmail removes
/// Bcc itself when it sends; a server may not. The rest is left byte for
/// byte, so both copies keep the same Message-ID.
pub fn without_bcc(raw: &[u8]) -> Vec<u8> {
    let end = raw
        .windows(4)
        .position(|w| w == b"\r\n\r\n")
        .map_or(raw.len(), |p| p + 2);
    let (head, body) = raw.split_at(end);
    let mut out = Vec::with_capacity(raw.len());
    let mut skipping = false;
    for line in head.split_inclusive(|&b| b == b'\n') {
        let folded = line.first().is_some_and(|b| *b == b' ' || *b == b'\t');
        if !folded {
            skipping = line.len() >= 4 && line[..4].eq_ignore_ascii_case(b"bcc:");
        }
        if !skipping {
            out.extend_from_slice(line);
        }
    }
    out.extend_from_slice(body);
    out
}

/// Sends `message` to `envelope`'s recipients through `server`.
pub async fn send(server: &Server<'_>, envelope: &Envelope, message: &[u8]) -> Result<()> {
    #[cfg(test)]
    if let Some(tls) = super::test_server::trusted_on_this_thread() {
        return deliver(server, tls, envelope, message, TIMEOUT).await;
    }
    let tls = TlsParameters::new(server.host.to_string()).map_err(|e| failed(Step::Connect, &e))?;
    deliver(server, tls, envelope, message, TIMEOUT).await
}

/// Connects, encrypts and signs in, then says goodbye without sending
/// anything: the check behind "Test connection".
pub async fn check(server: &Server<'_>) -> Result<()> {
    #[cfg(test)]
    if let Some(tls) = super::test_server::trusted_on_this_thread() {
        return check_with(server, tls, TIMEOUT).await;
    }
    let tls = TlsParameters::new(server.host.to_string()).map_err(|e| failed(Step::Connect, &e))?;
    check_with(server, tls, TIMEOUT).await
}

pub(super) async fn check_with(
    server: &Server<'_>,
    tls: TlsParameters,
    limit: Duration,
) -> Result<()> {
    let conn = connect(server, tls, limit).await?;
    goodbye(conn, limit).await;
    Ok(())
}

/// The steps of a send, each with its own way of saying what failed.
#[derive(Clone, Copy, PartialEq, Eq)]
enum Step {
    /// Reaching the server, encrypting from the start, and its hello.
    Connect,
    Starttls,
    SignIn,
    /// `MAIL`, `RCPT` and `DATA`: the server knows of the email, but has
    /// none of it yet.
    Envelope,
    /// The email itself, up to the server's answer: once it's written, the
    /// server may have taken it.
    Message,
}

/// Runs one step, giving up after `limit`: a server that stops answering
/// can't leave a send waiting.
async fn within<T>(
    step: Step,
    limit: Duration,
    work: impl std::future::Future<Output = std::result::Result<T, lettre::transport::smtp::Error>>,
) -> Result<T> {
    match tokio::time::timeout(limit, work).await {
        Ok(Ok(t)) => Ok(t),
        Ok(Err(e)) => Err(failed(step, &e)),
        Err(_) => Err(stopped_answering(step)),
    }
}

/// [`send`] with the TLS settings and time limit given (tests trust their
/// own certificate authority this way, and wait less; certificates are
/// checked all the same).
pub(super) async fn deliver(
    server: &Server<'_>,
    tls: TlsParameters,
    envelope: &Envelope,
    message: &[u8],
    limit: Duration,
) -> Result<()> {
    let mut conn = connect(server, tls, limit).await?;
    let handed = hand_over(&mut conn, envelope, message, limit).await;
    match handed {
        Ok(()) => {
            // Taken. The goodbye goes on by itself: the send is done, and
            // the copy for Gmail's Sent shouldn't wait on a server that
            // never says goodbye. One that fails or never comes changes
            // nothing.
            tokio::spawn(goodbye(conn, limit));
            Ok(())
        }
        Err(e) => {
            let _ = tokio::time::timeout(limit, conn.abort()).await;
            Err(e)
        }
    }
}

/// What lettre's own `send` does, a step at a time, so each step has its
/// time limit and a failure says which step it was.
async fn hand_over(
    conn: &mut AsyncSmtpConnection,
    envelope: &Envelope,
    message: &[u8],
    limit: Duration,
) -> Result<()> {
    let mut options = Vec::new();
    let non_ascii = envelope
        .from()
        .into_iter()
        .chain(envelope.to())
        .any(|a| !AsRef::<str>::as_ref(a).is_ascii());
    if non_ascii {
        if !conn.server_info().supports_feature(Extension::SmtpUtfEight) {
            return Err(CoreError::Other(
                "The mail server can't take addresses with characters outside English. It \
                 wasn't sent."
                    .into(),
            ));
        }
        options.push(MailParameter::SmtpUtfEight);
    }
    if !message.is_ascii() {
        if !conn.server_info().supports_feature(Extension::EightBitMime) {
            return Err(CoreError::Other(
                "The mail server can't take this email's characters. It wasn't sent.".into(),
            ));
        }
        options.push(MailParameter::Body(MailBodyParameter::EightBitMime));
    }
    within(
        Step::Envelope,
        limit,
        conn.command(Mail::new(envelope.from().cloned(), options)),
    )
    .await?;
    for to in envelope.to() {
        within(
            Step::Envelope,
            limit,
            conn.command(Rcpt::new(to.clone(), vec![])),
        )
        .await?;
    }
    let ready = within(Step::Envelope, limit, conn.command(Data)).await?;
    if !ready.has_code(354) {
        // Out of step with the server: writing the email now could have it
        // read as commands.
        return Err(CoreError::Network(
            "the mail server answered out of turn; nothing was sent".into(),
        ));
    }
    let taken = within(Step::Message, limit, conn.message(message)).await?;
    if taken.code().severity != Severity::PositiveCompletion {
        return Err(stopped_answering(Step::Message));
    }
    Ok(())
}

/// Says goodbye, as a courtesy: nothing waits on it for long.
async fn goodbye(mut conn: AsyncSmtpConnection, limit: Duration) {
    if tokio::time::timeout(limit, conn.quit()).await.is_err() {
        let _ = tokio::time::timeout(limit, conn.abort()).await;
    }
}

/// Connects, encrypts and signs in: nothing is sent until all three
/// worked.
async fn connect(
    server: &Server<'_>,
    tls: TlsParameters,
    limit: Duration,
) -> Result<AsyncSmtpConnection> {
    let (wrapped, upgrade) = match server.security {
        Security::Tls => (Some(tls), None),
        Security::Starttls => (None, Some(tls)),
    };
    let mut conn = within(
        Step::Connect,
        limit,
        AsyncSmtpConnection::connect_tokio1(
            (server.host, server.port),
            Some(limit),
            &HELLO,
            wrapped,
            None,
        ),
    )
    .await?;
    let ready = async {
        if let Some(tls) = upgrade {
            // Fails when the server doesn't offer STARTTLS: never go on in
            // the clear.
            within(Step::Starttls, limit, conn.starttls(tls, &HELLO)).await?;
        }
        if !conn.is_encrypted() {
            // Not expected: both kinds of connection encrypt or fail.
            return Err(CoreError::Other(
                "The connection to the mail server isn't encrypted. Nothing was sent.".into(),
            ));
        }
        let credentials = Credentials::new(server.username.into(), server.password.into());
        within(
            Step::SignIn,
            limit,
            conn.auth(&[Mechanism::Plain, Mechanism::Login], &credentials),
        )
        .await?;
        Ok(())
    }
    .await;
    if let Err(e) = ready {
        let _ = tokio::time::timeout(limit, conn.abort()).await;
        return Err(e);
    }
    Ok(conn)
}

/// The server's status code, for the message: its reply text stays out,
/// since a server can quote an address or part of the email in it.
fn code(e: &lettre::transport::smtp::Error) -> String {
    e.status()
        .map(|c| format!(" (code {c})"))
        .unwrap_or_default()
}

/// What a failed step means for the email.
fn failed(step: Step, e: &lettre::transport::smtp::Error) -> CoreError {
    let refused = e.is_permanent() || e.is_transient();
    match step {
        Step::Connect | Step::Starttls if e.is_tls() || certificate_refused(e) => CoreError::Other(
            "The connection to the mail server couldn't be secured (its certificate wasn't \
                 accepted). Nothing was sent."
                .into(),
        ),
        Step::Starttls if e.is_client() => CoreError::Other(
            "The mail server doesn't offer STARTTLS, so nothing was sent. Try TLS, usually on \
             port 465."
                .into(),
        ),
        Step::SignIn if e.is_client() => CoreError::Other(
            "The mail server doesn't offer a way to sign in with a password. Nothing was sent."
                .into(),
        ),
        Step::SignIn if refused => CoreError::Invalid(
            "The mail server didn't accept the user name or password. Nothing was sent.".into(),
        ),
        Step::Connect | Step::Starttls if refused => CoreError::Other(format!(
            "The mail server refused the connection{}. Nothing was sent.",
            code(e)
        )),
        Step::Envelope | Step::Message if e.is_permanent() => CoreError::Invalid(format!(
            "The mail server refused the email{}. It wasn't sent.",
            code(e)
        )),
        Step::Envelope | Step::Message if e.is_transient() => CoreError::Other(format!(
            "The mail server can't take the email right now{}. It wasn't sent; try again later.",
            code(e)
        )),
        Step::Message => stopped_answering(step),
        _ => CoreError::Network("lost the connection to the mail server; nothing was sent".into()),
    }
}

/// A step that broke off or ran out of time without the server's answer.
/// Only once the email has been written can the server have taken it.
fn stopped_answering(step: Step) -> CoreError {
    if step == Step::Message {
        CoreError::MaybeSent(
            "The connection to the mail server broke while the email was being sent, so it may \
             have gone. Check with a recipient before sending it again."
                .into(),
        )
    } else {
        CoreError::Network("the mail server stopped answering; nothing was sent".into())
    }
}

/// Whether the failure comes from a certificate that wasn't accepted. With
/// TLS from the start, lettre reports the handshake as a network error;
/// rustls's reason is further down the chain of causes.
fn certificate_refused(e: &lettre::transport::smtp::Error) -> bool {
    let mut cause: Option<&dyn std::error::Error> = Some(e);
    while let Some(c) = cause {
        if c.to_string().to_ascii_lowercase().contains("certificate") {
            return true;
        }
        cause = c.source();
    }
    false
}

#[cfg(test)]
mod tests {
    use super::super::test_server::{Behavior, TestServer};
    use super::*;

    const RAW: &[u8] = b"From: Maya Chen <maya@studio.example>\r\n\
To: <jordan@y.example>\r\n\
Bcc: <priya@y.example>,\r\n <hidden@y.example>\r\n\
Subject: Plans\r\n\
BCC: <shouted@y.example>\r\n\
Message-ID: <one@studio.example>\r\n\
\r\n\
Bcc: in the body stays\r\n";

    fn server<'a>(test: &'a TestServer, security: Security) -> Server<'a> {
        Server {
            // The address the test server listens on. "localhost" would
            // try IPv6 first, which Windows takes about 2 s to give up
            // on; the certificate is still checked for "localhost".
            host: "127.0.0.1",
            port: test.port,
            security,
            username: "maya",
            password: "pa55word",
        }
    }

    fn envelope_all() -> Envelope {
        envelope(
            "maya@studio.example",
            [
                "jordan@y.example",
                "priya@y.example",
                "hidden@y.example",
                "JORDAN@y.example",
            ],
        )
        .unwrap()
    }

    #[test]
    fn removes_bcc_and_its_folded_lines_from_the_headers_only() {
        let out = String::from_utf8(without_bcc(RAW)).unwrap();
        assert!(!out.contains("priya@"), "{out}");
        assert!(!out.contains("hidden@"), "{out}");
        assert!(!out.contains("shouted@"), "{out}");
        assert!(out.contains("To: <jordan@y.example>\r\nSubject: Plans\r\n"));
        assert!(out.contains("Message-ID: <one@studio.example>"));
        assert!(out.ends_with("\r\n\r\nBcc: in the body stays\r\n"));
    }

    #[test]
    fn the_envelope_has_every_recipient_once() {
        let e = envelope_all();
        let to: Vec<String> = e.to().iter().map(ToString::to_string).collect();
        assert_eq!(
            to,
            ["jordan@y.example", "priya@y.example", "hidden@y.example"]
        );
        assert!(envelope("maya@studio.example", ["not an address"]).is_err());
    }

    #[tokio::test]
    async fn sends_over_tls_with_the_bcc_only_in_the_envelope() {
        for security in [Security::Tls, Security::Starttls] {
            let test = TestServer::start(security, Behavior::Accept).await;
            let message = without_bcc(RAW);
            deliver(
                &server(&test, security),
                test.client_tls(),
                &envelope_all(),
                &message,
                TIMEOUT,
            )
            .await
            .unwrap();
            let got = test.received().await;
            assert_eq!(got.auth, Some(("maya".into(), "pa55word".into())));
            assert_eq!(
                got.recipients,
                ["jordan@y.example", "priya@y.example", "hidden@y.example"]
            );
            assert!(!String::from_utf8_lossy(&got.data).contains("priya@"));
            assert!(got.encrypted_before_auth, "{security:?}");
            assert_eq!(got.hello, "[127.0.0.1]");
        }
    }

    #[tokio::test]
    async fn never_goes_on_in_the_clear_or_with_an_unknown_certificate() {
        // No STARTTLS offered: nothing is said past hello.
        let test = TestServer::start(Security::Starttls, Behavior::NoStarttls).await;
        let e = deliver(
            &server(&test, Security::Starttls),
            test.client_tls(),
            &envelope_all(),
            RAW,
            TIMEOUT,
        )
        .await
        .unwrap_err();
        assert!(e.to_string().contains("STARTTLS"), "{e}");
        assert_eq!(test.received().await.auth, None);

        // A certificate from an authority nobody trusts.
        for security in [Security::Tls, Security::Starttls] {
            let test = TestServer::start(security, Behavior::Accept).await;
            let e = send(&server(&test, security), &envelope_all(), RAW)
                .await
                .unwrap_err();
            assert!(e.to_string().contains("certificate"), "{security:?}: {e}");
            assert_eq!(test.received().await.auth, None);
        }
    }

    #[tokio::test]
    async fn the_connection_test_signs_in_and_sends_nothing() {
        let test = TestServer::start(Security::Starttls, Behavior::Accept).await;
        super::super::test_server::trust_on_this_thread(&test);
        check(&server(&test, Security::Starttls)).await.unwrap();
        let got = test.received().await;
        assert_eq!(got.auth, Some(("maya".into(), "pa55word".into())));
        assert!(got.recipients.is_empty() && got.data.is_empty());

        let test = TestServer::start(Security::Tls, Behavior::RejectPassword).await;
        super::super::test_server::trust_on_this_thread(&test);
        let e = check(&server(&test, Security::Tls)).await.unwrap_err();
        assert!(e.to_string().contains("user name or password"), "{e}");
    }

    /// A short time limit, so a server that stops answering ends the test
    /// quickly. It covers every step, connecting and the TLS handshake
    /// too, so it leaves room for a slow machine.
    const SHORT: Duration = Duration::from_secs(2);

    #[tokio::test]
    async fn says_whether_the_email_went() {
        // Only a break after the email was written may have sent it.
        let cases = [
            (Behavior::RejectPassword, "user name or password", false),
            (
                Behavior::RejectRecipient,
                "refused the email (code 550)",
                false,
            ),
            (Behavior::BusyAtData, "right now (code 451)", false),
            (Behavior::DropAtRcpt, "nothing was sent", false),
            (Behavior::StallAtRcpt, "nothing was sent", false),
            (Behavior::DropAfterData, "may have gone", true),
            (Behavior::StallAfterData, "may have gone", true),
        ];
        for (behavior, says, maybe) in cases {
            let test = TestServer::start(Security::Tls, behavior).await;
            let e = deliver(
                &server(&test, Security::Tls),
                test.client_tls(),
                &envelope_all(),
                RAW,
                SHORT,
            )
            .await
            .unwrap_err();
            assert!(e.to_string().contains(says), "{behavior:?}: {e}");
            assert_eq!(matches!(e, CoreError::MaybeSent(_)), maybe, "{behavior:?}");
            // The server's own words (which can quote the email) stay out.
            assert!(!e.to_string().contains("no such user"), "{e}");
        }
    }

    #[tokio::test]
    async fn a_goodbye_that_never_comes_doesnt_hold_up_the_send() {
        let test = TestServer::start(Security::Tls, Behavior::StallAtQuit).await;
        let started = std::time::Instant::now();
        deliver(
            &server(&test, Security::Tls),
            test.client_tls(),
            &envelope_all(),
            RAW,
            SHORT,
        )
        .await
        .unwrap();
        // Back as soon as the server took it, not after the goodbye's
        // time limit.
        assert!(started.elapsed() < SHORT, "{:?}", started.elapsed());
        assert!(!test.received().await.data.is_empty());
    }
}
