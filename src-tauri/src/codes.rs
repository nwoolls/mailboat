//! Sign-in codes in new mail, for the window's top-right notice
//! (`mail_core::mail::codes` finds them).

use std::sync::Arc;
use std::time::Duration;

use mail_core::db::Db;
use mail_core::mail::codes::{self, ArrivedCode};
use mail_core::model::MessageId;
use serde::{Deserialize, Serialize};
use specta::Type;
use tauri::{AppHandle, Manager};
use tauri_specta::Event;

use crate::state::AppState;

/// A sign-in code arrived in new mail.
#[derive(Debug, Clone, Serialize, Deserialize, Type, Event)]
pub struct SignInCodeEvent(pub ArrivedCode);

/// The longest to wait for the bodies of messages that may hold a code: a
/// banner waits that long for the code, and then goes without it (unless it
/// shows only for a code).
const BODY_WAIT: Duration = Duration::from_secs(10);

/// Tells the window about codes in new messages (`codes::in_messages`): at
/// once those `found`, and after downloading the body those in `needs_body`,
/// whose subject says there's a code but whose snippet doesn't show it.
///
/// Calls `when_read` once the bodies are read, so a banner can show the code
/// rather than the snippet's start. When that takes longer than `BODY_WAIT`,
/// it's called then too, for the banners that don't need the code.
pub fn arrived(
    app: &AppHandle,
    db: &Arc<Db>,
    found: Vec<ArrivedCode>,
    needs_body: Vec<MessageId>,
    mut when_read: impl FnMut() + Send + 'static,
) {
    for code in found {
        let _ = SignInCodeEvent(code).emit(app);
    }
    if needs_body.is_empty() {
        return;
    }
    let (app, db) = (app.clone(), db.clone());
    tauri::async_runtime::spawn(async move {
        let mut reading = std::pin::pin!(read_bodies(&app, &db, needs_body));
        // The download carries on past `BODY_WAIT`: the window's notice still
        // gets the code, and so does a banner only a code is shown for.
        if tokio::time::timeout(BODY_WAIT, &mut reading).await.is_err() {
            when_read();
            reading.await;
        }
        when_read();
    });
}

async fn read_bodies(app: &AppHandle, db: &Arc<Db>, needs_body: Vec<MessageId>) {
    let Some(state) = app.try_state::<AppState>() else {
        return;
    };
    for m in needs_body {
        let account = mail_core::db::store::message_gmail_ref(&db.conn(), m);
        let Ok((account, _)) = account else { continue };
        let Ok(gmail) = state.gmail_for(account) else {
            continue;
        };
        // The owner is likely waiting on this code: ahead of sync.
        if mail_core::sync::fetch_body(db, &gmail.interactive(), m)
            .await
            .is_err()
        {
            continue;
        }
        let again = codes::in_messages(&db.conn(), &[m]);
        if let Ok((found, _)) = again {
            // The conversation's row can show the code now: have the lists look again.
            if !found.is_empty() {
                let _ = crate::events::MailChangedEvent::mail(account).emit(app);
            }
            for code in found {
                let _ = SignInCodeEvent(code).emit(app);
            }
        }
    }
}
