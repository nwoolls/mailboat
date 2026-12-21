//! The image clients (prefetching, and an image's Save, Copy and Open)
//! ignore proxy settings. A proxy looks the name up itself, so the
//! client's public-only resolver would never see the address, and a sender
//! could reach a device on the reader's network through it.
//!
//! The proxy is set through `HTTPS_PROXY` and friends, which reqwest reads
//! on every system (macOS and Windows add their own settings, used for a
//! scheme no variable sets; the test sets every scheme). Environment
//! variables belong to the whole process, so this file holds a single
//! test, in its own test program.

use std::sync::atomic::{AtomicUsize, Ordering};
use std::sync::Arc;

use mail_core::mail::prefetch::{image_client, Prefetch};
use mail_core::mail::saved_image::fetch_web_image;
use mail_core::sealed::Sealed;
use tokio::io::AsyncWriteExt;
use tokio::net::TcpListener;

/// An image on this computer: without a proxy the client's resolver refuses
/// the name at once, with no lookup on the network, and nothing is fetched.
/// Through a proxy, the proxy would be asked for it.
const IMAGE: &str = "https://localhost/a.png";

/// A stand-in proxy on this computer that counts the connections it gets
/// and refuses each one.
async fn proxy() -> (String, Arc<AtomicUsize>) {
    let listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
    let address = listener.local_addr().unwrap();
    let seen = Arc::new(AtomicUsize::new(0));
    let counted = seen.clone();
    tokio::spawn(async move {
        while let Ok((mut stream, _)) = listener.accept().await {
            counted.fetch_add(1, Ordering::SeqCst);
            let _ = stream
                .write_all(b"HTTP/1.1 502 Bad Gateway\r\ncontent-length: 0\r\n\r\n")
                .await;
        }
    });
    (format!("http://{address}"), seen)
}

#[tokio::test]
async fn the_image_clients_ignore_proxy_settings() {
    let (proxy, seen) = proxy().await;
    for name in [
        "HTTPS_PROXY",
        "https_proxy",
        "HTTP_PROXY",
        "http_proxy",
        "ALL_PROXY",
        "all_proxy",
    ] {
        std::env::set_var(name, &proxy);
    }
    // `REQUEST_METHOD` makes reqwest skip the proxy variables (CGI mode).
    for name in ["NO_PROXY", "no_proxy", "REQUEST_METHOD"] {
        std::env::remove_var(name);
    }

    let dir = tempfile::tempdir().unwrap();
    let prefetch = Prefetch::new(Sealed::new(dir.path().to_path_buf(), None)).unwrap();
    let clients = [
        ("prefetch", prefetch.http),
        ("Save, Copy and Open", image_client().unwrap()),
    ];
    for (what, http) in clients {
        assert!(fetch_web_image(&http, IMAGE, 1024).await.is_err());
        assert_eq!(
            seen.load(Ordering::SeqCst),
            0,
            "{what} went through the proxy"
        );
    }

    // A client with reqwest's defaults does go through it, so the settings
    // above are read and the check can fail.
    let plain = reqwest::Client::builder()
        .timeout(std::time::Duration::from_secs(5))
        .build()
        .unwrap();
    assert!(fetch_web_image(&plain, IMAGE, 1024).await.is_err());
    assert!(
        seen.load(Ordering::SeqCst) > 0,
        "the stand-in proxy was used"
    );
}
