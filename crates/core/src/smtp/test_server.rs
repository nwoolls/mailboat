//! A stand-in mail server for the tests: one connection, over real TLS
//! (TLS from the start, or STARTTLS), with a certificate from an authority
//! made for each test. It records what the client said and can refuse or
//! break off at the steps the tests ask for.

use std::sync::{Arc, Mutex};
use std::time::Duration;

use base64::Engine;
use lettre::transport::smtp::client::{Certificate, CertificateStore, TlsParameters};
use rcgen::{BasicConstraints, CertificateParams, CertifiedIssuer, IsCa, KeyPair};
use rustls::pki_types::{CertificateDer, PrivateKeyDer, PrivatePkcs8KeyDer};
use tokio::io::{AsyncBufReadExt, AsyncRead, AsyncWrite, AsyncWriteExt, BufReader};
use tokio::net::TcpListener;
use tokio::task::JoinHandle;

use super::Security;

thread_local! {
    static TRUSTED: std::cell::RefCell<Option<TlsParameters>> = const { std::cell::RefCell::new(None) };
}

/// Makes [`super::send`] trust `server`'s authority on this thread (a
/// `#[tokio::test]` runs on one), for tests that go through the app's own
/// path. Certificates are checked all the same.
pub fn trust_on_this_thread(server: &TestServer) {
    let tls = server.client_tls();
    TRUSTED.with(|t| *t.borrow_mut() = Some(tls));
}

pub fn trusted_on_this_thread() -> Option<TlsParameters> {
    TRUSTED.with(|t| t.borrow().clone())
}

/// What the server does.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Behavior {
    Accept,
    /// Doesn't offer STARTTLS.
    NoStarttls,
    /// Refuses the user name and password (535).
    RejectPassword,
    /// Refuses the second recipient (550).
    RejectRecipient,
    /// Busy when the message is about to come (451).
    BusyAtData,
    /// Takes the whole message, then closes without answering.
    DropAfterData,
    /// Closes without answering the first recipient: no email was written.
    DropAtRcpt,
    /// Stops answering at the first recipient (still reading).
    StallAtRcpt,
    /// Takes the whole message, then stops answering (still reading).
    StallAfterData,
    /// Takes the message, then never answers the goodbye.
    StallAtQuit,
}

/// Reads on until the client hangs up, answering nothing: a server that
/// stopped answering.
async fn silent<S: AsyncRead + AsyncWrite + Unpin>(io: &mut BufReader<S>) -> Option<S> {
    let mut line = Vec::new();
    while io.read_until(b'\n', &mut line).await.ok()? > 0 {
        line.clear();
    }
    None
}

/// What the client did.
#[derive(Debug, Default, Clone)]
pub struct Received {
    pub hello: String,
    pub auth: Option<(String, String)>,
    pub encrypted_before_auth: bool,
    pub recipients: Vec<String>,
    pub data: Vec<u8>,
}

pub struct TestServer {
    pub port: u16,
    ca: CertificateDer<'static>,
    received: Arc<Mutex<Received>>,
    task: Mutex<Option<JoinHandle<()>>>,
}

impl TestServer {
    pub async fn start(security: Security, behavior: Behavior) -> Self {
        let ca_params = {
            let mut p = CertificateParams::new(Vec::<String>::new()).unwrap();
            p.is_ca = IsCa::Ca(BasicConstraints::Unconstrained);
            p
        };
        let ca = CertifiedIssuer::self_signed(ca_params, KeyPair::generate().unwrap()).unwrap();
        let leaf_key = KeyPair::generate().unwrap();
        let leaf = CertificateParams::new(vec!["localhost".to_string()])
            .unwrap()
            .signed_by(&leaf_key, &ca)
            .unwrap();
        let config = rustls::ServerConfig::builder_with_provider(Arc::new(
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
        let acceptor = tokio_rustls::TlsAcceptor::from(Arc::new(config));

        let listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
        let port = listener.local_addr().unwrap().port();
        let received = Arc::new(Mutex::new(Received::default()));
        let record = received.clone();
        let task = tokio::spawn(async move {
            let Ok((tcp, _)) = listener.accept().await else {
                return;
            };
            match security {
                Security::Tls => {
                    if let Ok(tls) = acceptor.accept(tcp).await {
                        session(tls, true, behavior, &record).await;
                    }
                }
                Security::Starttls => {
                    if let Some(tcp) = session(tcp, false, behavior, &record).await {
                        if let Ok(tls) = acceptor.accept(tcp).await {
                            session(tls, true, behavior, &record).await;
                        }
                    }
                }
            }
        });
        Self {
            port,
            ca: ca.der().clone(),
            received,
            task: Mutex::new(Some(task)),
        }
    }

    /// TLS settings that trust only this server's authority. Certificates
    /// are checked as usual.
    pub fn client_tls(&self) -> TlsParameters {
        TlsParameters::builder("localhost".into())
            .certificate_store(CertificateStore::None)
            .add_root_certificate(Certificate::from_der(self.ca.to_vec()).unwrap())
            .build_rustls()
            .unwrap()
    }

    /// What the client did, once the connection is over.
    pub async fn received(&self) -> Received {
        let task = self.task.lock().unwrap().take();
        if let Some(task) = task {
            tokio::time::timeout(Duration::from_secs(10), task)
                .await
                .expect("the test server's connection didn't end")
                .unwrap();
        }
        self.received.lock().unwrap().clone()
    }
}

/// One stretch of the conversation. Returns the stream when the client
/// asked for STARTTLS (and was told to go ahead), to go on encrypted.
async fn session<S: AsyncRead + AsyncWrite + Unpin>(
    stream: S,
    encrypted: bool,
    behavior: Behavior,
    record: &Mutex<Received>,
) -> Option<S> {
    let mut io = BufReader::new(stream);
    if !encrypted || record.lock().unwrap().hello.is_empty() {
        // The greeting comes first, on a new connection only.
        io.write_all(b"220 test ready\r\n").await.ok()?;
    }
    let mut line = String::new();
    loop {
        line.clear();
        if io.read_line(&mut line).await.ok()? == 0 {
            return None;
        }
        let command = line.trim_end().to_string();
        let upper = command.to_ascii_uppercase();
        let reply: &[u8] = if upper.starts_with("EHLO") {
            record.lock().unwrap().hello = command[4..].trim().to_string();
            if !encrypted && behavior != Behavior::NoStarttls {
                b"250-test\r\n250-STARTTLS\r\n250 8BITMIME\r\n"
            } else {
                b"250-test\r\n250-AUTH PLAIN LOGIN\r\n250 8BITMIME\r\n"
            }
        } else if upper == "STARTTLS" {
            io.write_all(b"220 go ahead\r\n").await.ok()?;
            return Some(io.into_inner());
        } else if let Some(plain) = upper.strip_prefix("AUTH PLAIN ") {
            let decoded = base64::engine::general_purpose::STANDARD
                .decode(command[command.len() - plain.len()..].trim())
                .unwrap_or_default();
            let parts: Vec<String> = decoded
                .split(|b| *b == 0)
                .map(|p| String::from_utf8_lossy(p).into_owned())
                .collect();
            {
                let mut r = record.lock().unwrap();
                r.auth = parts.get(1).cloned().zip(parts.get(2).cloned());
                r.encrypted_before_auth = encrypted;
            }
            if behavior == Behavior::RejectPassword {
                b"535 5.7.8 authentication failed\r\n"
            } else {
                b"235 2.7.0 ok\r\n"
            }
        } else if upper.starts_with("MAIL FROM") {
            b"250 ok\r\n"
        } else if upper.starts_with("RCPT TO") && behavior == Behavior::DropAtRcpt {
            return None;
        } else if upper.starts_with("RCPT TO") && behavior == Behavior::StallAtRcpt {
            return silent(&mut io).await;
        } else if upper.starts_with("RCPT TO") {
            let to = command
                .split_once('<')
                .and_then(|(_, r)| r.split_once('>'))
                .map(|(a, _)| a.to_string())
                .unwrap_or_default();
            let mut r = record.lock().unwrap();
            r.recipients.push(to);
            if behavior == Behavior::RejectRecipient && r.recipients.len() == 2 {
                b"550 5.1.1 no such user\r\n"
            } else {
                b"250 ok\r\n"
            }
        } else if upper == "DATA" {
            if behavior == Behavior::BusyAtData {
                b"451 4.3.0 busy\r\n"
            } else {
                io.write_all(b"354 go ahead\r\n").await.ok()?;
                let mut data = Vec::new();
                loop {
                    let mut chunk = Vec::new();
                    if io.read_until(b'\n', &mut chunk).await.ok()? == 0 {
                        return None;
                    }
                    if chunk == b".\r\n" {
                        break;
                    }
                    data.extend_from_slice(&chunk);
                }
                record.lock().unwrap().data = data;
                if behavior == Behavior::DropAfterData {
                    return None;
                }
                if behavior == Behavior::StallAfterData {
                    return silent(&mut io).await;
                }
                b"250 queued\r\n"
            }
        } else if upper == "RSET" || upper == "NOOP" {
            b"250 ok\r\n"
        } else if upper == "QUIT" && behavior == Behavior::StallAtQuit {
            return silent(&mut io).await;
        } else if upper == "QUIT" {
            let _ = io.write_all(b"221 bye\r\n").await;
            return None;
        } else {
            b"500 unknown\r\n"
        };
        io.write_all(reply).await.ok()?;
    }
}
