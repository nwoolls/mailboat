//! The conversation with the mail server, through `lettre`'s SMTP client
//! (rustls, the system's certificate checks).
//!
//! It runs in two phases, so a failure can say whether the email went.
//! Connecting, encrypting and signing in come first: if they fail,
//! nothing was sent. Then the message itself: a refusal from the server
//! there is final too, but a connection that breaks or stops answering
//! may have lost only the server's "accepted", so the email may have
//! gone. That case is never retried, here or by the caller, since a retry
//! could send it twice.

use std::net::Ipv4Addr;
use std::time::Duration;

use lettre::address::{Address as SmtpAddress, Envelope};
use lettre::transport::smtp::authentication::{Credentials, Mechanism};
use lettre::transport::smtp::client::{AsyncSmtpConnection, TlsParameters};
use lettre::transport::smtp::extension::ClientId;

use super::Security;
use crate::error::{CoreError, Result};

/// How long the server may take to answer any one step.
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
        return deliver(server, tls, envelope, message).await;
    }
    let tls = TlsParameters::new(server.host.to_string()).map_err(|e| connect_error(&e))?;
    deliver(server, tls, envelope, message).await
}

/// Connects, encrypts and signs in, then says goodbye without sending
/// anything: the check behind "Test connection".
pub async fn check(server: &Server<'_>) -> Result<()> {
    #[cfg(test)]
    if let Some(tls) = super::test_server::trusted_on_this_thread() {
        return check_with(server, tls).await;
    }
    let tls = TlsParameters::new(server.host.to_string()).map_err(|e| connect_error(&e))?;
    check_with(server, tls).await
}

async fn check_with(server: &Server<'_>, tls: TlsParameters) -> Result<()> {
    let mut conn = connect(server, tls).await?;
    let _ = conn.quit().await;
    Ok(())
}

/// [`send`] with the TLS settings given (tests trust their own
/// certificate authority this way; certificates are checked all the same).
pub(super) async fn deliver(
    server: &Server<'_>,
    tls: TlsParameters,
    envelope: &Envelope,
    message: &[u8],
) -> Result<()> {
    let mut conn = connect(server, tls).await?;
    let sent = conn.send(envelope, message).await;
    match sent {
        Ok(_) => {
            // Taken. A goodbye that fails changes nothing.
            let _ = conn.quit().await;
            Ok(())
        }
        Err(e) => {
            conn.abort().await;
            Err(send_error(&e))
        }
    }
}

/// Connects, encrypts and signs in: nothing is sent until all three
/// worked.
async fn connect(server: &Server<'_>, tls: TlsParameters) -> Result<AsyncSmtpConnection> {
    let (wrapped, upgrade) = match server.security {
        Security::Tls => (Some(tls), None),
        Security::Starttls => (None, Some(tls)),
    };
    let mut conn = AsyncSmtpConnection::connect_tokio1(
        (server.host, server.port),
        Some(TIMEOUT),
        &HELLO,
        wrapped,
        None,
    )
    .await
    .map_err(|e| connect_error(&e))?;
    if let Some(tls) = upgrade {
        // Fails when the server doesn't offer STARTTLS: never go on in the
        // clear.
        if let Err(e) = conn.starttls(tls, &HELLO).await {
            conn.abort().await;
            return Err(connect_error(&e));
        }
    }
    if !conn.is_encrypted() {
        // Not expected: both kinds of connection encrypt or fail.
        conn.abort().await;
        return Err(CoreError::Other(
            "The connection to the mail server isn't encrypted. Nothing was sent.".into(),
        ));
    }
    let credentials = Credentials::new(server.username.into(), server.password.into());
    if let Err(e) = conn
        .auth(&[Mechanism::Plain, Mechanism::Login], &credentials)
        .await
    {
        conn.abort().await;
        return Err(connect_error(&e));
    }
    Ok(conn)
}

/// A failure before anything was sent.
fn connect_error(e: &lettre::transport::smtp::Error) -> CoreError {
    let code = e.status().map(|c| c.to_string());
    if e.is_tls() || certificate_refused(e) {
        CoreError::Other(
            "The connection to the mail server couldn't be secured (its certificate wasn't \
             accepted). Nothing was sent."
                .into(),
        )
    } else if matches!(code.as_deref(), Some("535" | "534" | "530" | "454")) {
        CoreError::Invalid(
            "The mail server didn't accept the user name or password. Nothing was sent.".into(),
        )
    } else if e.to_string().contains("STARTTLS") {
        CoreError::Other(
            "The mail server doesn't offer STARTTLS, so nothing was sent. Try TLS, usually on \
             port 465."
                .into(),
        )
    } else if e.to_string().contains("authentication mechanism") {
        CoreError::Other(
            "The mail server doesn't offer a way to sign in with a password. Nothing was sent."
                .into(),
        )
    } else if e.is_permanent() || e.is_transient() {
        CoreError::Other(format!(
            "The mail server refused the connection ({e}). Nothing was sent."
        ))
    } else {
        CoreError::Network("couldn't reach the mail server; nothing was sent".into())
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

/// A failure while the message was being handed over.
fn send_error(e: &lettre::transport::smtp::Error) -> CoreError {
    if e.is_permanent() {
        CoreError::Invalid(format!(
            "The mail server refused the email ({e}). It wasn't sent."
        ))
    } else if e.is_transient() {
        CoreError::Other(format!(
            "The mail server can't take the email right now ({e}). It wasn't sent; try again \
             later."
        ))
    } else if e.is_client() {
        // Checks the client makes before handing anything over (a server
        // without 8BITMIME, say).
        CoreError::Other(format!(
            "The mail server can't take this email ({e}). It wasn't sent."
        ))
    } else {
        CoreError::MaybeSent(
            "The connection to the mail server broke while the email was being sent, so it may \
             have gone. Check with a recipient before sending it again."
                .into(),
        )
    }
}

#[cfg(test)]
mod tests {
    use super::super::test_server::{Behavior, TestServer};
    use super::*;

    const RAW: &[u8] = b"From: Maya Chen <maya@studio.example>\r\n\
To: <jordan@y.example>\r\n\
Bcc: <priya@y.example>,\r\n <hidden@y.example>\r\n\
Subject: Plans\r\n\
Message-ID: <one@studio.example>\r\n\
\r\n\
Bcc: in the body stays\r\n";

    fn server<'a>(test: &'a TestServer, security: Security) -> Server<'a> {
        Server {
            host: "localhost",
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

    #[tokio::test]
    async fn says_whether_the_email_went() {
        let cases = [
            (Behavior::RejectPassword, "user name or password"),
            (Behavior::RejectRecipient, "refused the email"),
            (Behavior::BusyAtData, "right now"),
            (Behavior::DropAfterData, "may have gone"),
        ];
        for (behavior, says) in cases {
            let test = TestServer::start(Security::Tls, behavior).await;
            let e = deliver(
                &server(&test, Security::Tls),
                test.client_tls(),
                &envelope_all(),
                RAW,
            )
            .await
            .unwrap_err();
            assert!(e.to_string().contains(says), "{behavior:?}: {e}");
            assert_eq!(
                matches!(e, CoreError::MaybeSent(_)),
                behavior == Behavior::DropAfterData,
                "{behavior:?}"
            );
        }
    }
}
