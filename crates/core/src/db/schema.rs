//! SQLite schema. Every Gmail-derived table carries `account_id` and a
//! `UNIQUE(account_id, gmail_*_id)` pair, because Gmail IDs are only unique
//! within one mailbox. Child tables reference parents through composite
//! `(account_id, id)` foreign keys, so a row can never point at another
//! account's thread or label.

pub const MIGRATION_V1: &str = r#"
CREATE TABLE accounts (
  id INTEGER PRIMARY KEY,
  google_sub TEXT NOT NULL UNIQUE,
  email TEXT NOT NULL,
  display_name TEXT,
  avatar_url TEXT,
  color TEXT NOT NULL,
  oauth_client TEXT NOT NULL,
  sort_order INTEGER NOT NULL DEFAULT 0,
  created_at INTEGER NOT NULL
);

CREATE TABLE labels (
  id INTEGER PRIMARY KEY,
  account_id INTEGER NOT NULL REFERENCES accounts(id) ON DELETE CASCADE,
  gmail_label_id TEXT NOT NULL,
  name TEXT NOT NULL,
  kind TEXT NOT NULL CHECK (kind IN ('system', 'user')),
  color_bg TEXT,
  color_fg TEXT,
  UNIQUE (account_id, gmail_label_id),
  UNIQUE (account_id, id)
);

CREATE TABLE threads (
  id INTEGER PRIMARY KEY,
  account_id INTEGER NOT NULL REFERENCES accounts(id) ON DELETE CASCADE,
  gmail_thread_id TEXT NOT NULL,
  subject TEXT NOT NULL DEFAULT '',
  snippet TEXT NOT NULL DEFAULT '',
  senders_json TEXT NOT NULL DEFAULT '[]',
  last_message_at INTEGER NOT NULL DEFAULT 0,
  message_count INTEGER NOT NULL DEFAULT 0,
  unread_count INTEGER NOT NULL DEFAULT 0,
  has_attachments INTEGER NOT NULL DEFAULT 0,
  UNIQUE (account_id, gmail_thread_id),
  UNIQUE (account_id, id)
);
CREATE INDEX threads_by_date ON threads (last_message_at DESC, id DESC);
CREATE INDEX threads_by_account_date ON threads (account_id, last_message_at DESC, id DESC);

CREATE TABLE messages (
  id INTEGER PRIMARY KEY,
  account_id INTEGER NOT NULL REFERENCES accounts(id) ON DELETE CASCADE,
  thread_id INTEGER NOT NULL,
  gmail_message_id TEXT NOT NULL,
  internal_date INTEGER NOT NULL,
  subject TEXT NOT NULL DEFAULT '',
  snippet TEXT NOT NULL DEFAULT '',
  from_name TEXT,
  from_email TEXT NOT NULL DEFAULT '',
  to_json TEXT NOT NULL DEFAULT '[]',
  cc_json TEXT NOT NULL DEFAULT '[]',
  rfc822_message_id TEXT,
  in_reply_to TEXT,
  references_header TEXT,
  has_attachments INTEGER NOT NULL DEFAULT 0,
  UNIQUE (account_id, gmail_message_id),
  UNIQUE (account_id, id),
  FOREIGN KEY (account_id, thread_id) REFERENCES threads (account_id, id) ON DELETE CASCADE
);
CREATE INDEX messages_by_thread ON messages (thread_id, internal_date);

CREATE TABLE message_labels (
  account_id INTEGER NOT NULL,
  message_id INTEGER NOT NULL,
  label_id INTEGER NOT NULL,
  PRIMARY KEY (message_id, label_id),
  FOREIGN KEY (account_id, message_id) REFERENCES messages (account_id, id) ON DELETE CASCADE,
  FOREIGN KEY (account_id, label_id) REFERENCES labels (account_id, id) ON DELETE CASCADE
);
CREATE INDEX message_labels_by_label ON message_labels (label_id);

-- Derived: the union of a thread's message labels. Rebuilt whenever a thread
-- changes, so list views never have to scan messages.
CREATE TABLE thread_labels (
  account_id INTEGER NOT NULL,
  thread_id INTEGER NOT NULL,
  label_id INTEGER NOT NULL,
  PRIMARY KEY (thread_id, label_id),
  FOREIGN KEY (account_id, thread_id) REFERENCES threads (account_id, id) ON DELETE CASCADE,
  FOREIGN KEY (account_id, label_id) REFERENCES labels (account_id, id) ON DELETE CASCADE
);
CREATE INDEX thread_labels_by_label ON thread_labels (label_id, thread_id);

CREATE TABLE message_bodies (
  message_id INTEGER PRIMARY KEY,
  account_id INTEGER NOT NULL,
  html TEXT,
  text TEXT,
  fetched_at INTEGER NOT NULL,
  FOREIGN KEY (account_id, message_id) REFERENCES messages (account_id, id) ON DELETE CASCADE
);

-- Gmail attachment IDs are not stable between fetches, so attachments are
-- keyed by their MIME part ID within the message.
CREATE TABLE attachments (
  id INTEGER PRIMARY KEY,
  account_id INTEGER NOT NULL,
  message_id INTEGER NOT NULL,
  part_id TEXT NOT NULL,
  gmail_attachment_id TEXT,
  filename TEXT NOT NULL,
  mime_type TEXT NOT NULL,
  size INTEGER NOT NULL DEFAULT 0,
  content_id TEXT,
  cached_path TEXT,
  UNIQUE (account_id, message_id, part_id),
  FOREIGN KEY (account_id, message_id) REFERENCES messages (account_id, id) ON DELETE CASCADE
);

CREATE TABLE drafts (
  id INTEGER PRIMARY KEY,
  account_id INTEGER NOT NULL REFERENCES accounts(id) ON DELETE CASCADE,
  gmail_draft_id TEXT NOT NULL,
  message_id INTEGER REFERENCES messages(id) ON DELETE SET NULL,
  updated_at INTEGER NOT NULL,
  UNIQUE (account_id, gmail_draft_id)
);

CREATE TABLE sync_state (
  account_id INTEGER PRIMARY KEY REFERENCES accounts(id) ON DELETE CASCADE,
  history_id INTEGER,
  status TEXT NOT NULL DEFAULT 'idle',
  error_kind TEXT,
  error_message TEXT,
  consecutive_failures INTEGER NOT NULL DEFAULT 0,
  backoff_until INTEGER,
  last_full_sync_at INTEGER,
  last_sync_at INTEGER
);

-- Describes a sender, not mailbox data, so it is deliberately global.
CREATE TABLE sender_image_prefs (
  sender_email TEXT PRIMARY KEY COLLATE NOCASE,
  allow_images INTEGER NOT NULL,
  updated_at INTEGER NOT NULL
);

-- Full-text index over all accounts. rowid = messages.id.
CREATE VIRTUAL TABLE messages_fts USING fts5 (
  subject, sender, recipients, snippet, body,
  tokenize = 'unicode61 remove_diacritics 2'
);
CREATE TRIGGER messages_fts_delete AFTER DELETE ON messages BEGIN
  DELETE FROM messages_fts WHERE rowid = old.id;
END;
"#;

/// Resumable full sync: remember the full sync in progress (its starting
/// historyId and start time) and when each thread was last written, so an
/// interrupted sync skips threads it already fetched instead of starting over.
pub const MIGRATION_V2: &str = r#"
ALTER TABLE threads ADD COLUMN synced_at INTEGER NOT NULL DEFAULT 0;
ALTER TABLE sync_state ADD COLUMN full_sync_history_id INTEGER;
ALTER TABLE sync_state ADD COLUMN full_sync_started_at INTEGER;
"#;

/// Which sync scope an account's cache covers (see `sync::engine::SCOPE_VERSION`).
/// Accounts synced under an older, narrower scope get a one-time widening pass.
pub const MIGRATION_V3: &str = r#"
ALTER TABLE sync_state ADD COLUMN scope_version INTEGER NOT NULL DEFAULT 0;
"#;

/// Received attachments (Milestone 3). `inline` marks parts the HTML body
/// shows itself (`cid:` images), which the reader doesn't list as files.
/// `parts_version` says which attachment rules a cached body was read
/// with; bodies cached before attachments were recorded are re-fetched
/// once when next opened (see `store::PARTS_VERSION`).
pub const MIGRATION_V4: &str = r#"
ALTER TABLE attachments ADD COLUMN inline INTEGER NOT NULL DEFAULT 0;
ALTER TABLE message_bodies ADD COLUMN parts_version INTEGER NOT NULL DEFAULT 0;
"#;

/// Sync's header-only fetch never saw attachments, so no cached thread had
/// a paperclip. `attachments_version` records the one-time catch-up that
/// asks Gmail which messages have attachments (`has:attachment`).
pub const MIGRATION_V5: &str = r#"
ALTER TABLE sync_state ADD COLUMN attachments_version INTEGER NOT NULL DEFAULT 0;
"#;

/// Bodies fetched by the first Milestone 3 build recorded attachments but
/// didn't update the paperclip flag, and the catch-up skips messages whose
/// body is known. Recompute the flag from their attachment lists.
pub const MIGRATION_V6: &str = r#"
UPDATE messages SET has_attachments =
  EXISTS (SELECT 1 FROM attachments a WHERE a.message_id = messages.id AND NOT a.inline)
WHERE EXISTS (SELECT 1 FROM message_bodies b WHERE b.message_id = messages.id AND b.parts_version >= 1);
UPDATE threads SET has_attachments =
  EXISTS (SELECT 1 FROM messages m WHERE m.thread_id = threads.id AND m.has_attachments);
"#;

/// Compose (Milestone 4). `reply_to_json` is the Reply-To header, which
/// replies go to instead of From; NULL means "not known yet" (synced before
/// sync asked for it), and is filled in on demand when replying.
/// `send_as` holds each account's Gmail "Send mail as" addresses (the
/// main address included), which compose offers as From.
pub const MIGRATION_V7: &str = r#"
ALTER TABLE messages ADD COLUMN reply_to_json TEXT;

CREATE TABLE send_as (
  id INTEGER PRIMARY KEY,
  account_id INTEGER NOT NULL REFERENCES accounts(id) ON DELETE CASCADE,
  email TEXT NOT NULL COLLATE NOCASE,
  display_name TEXT,
  reply_to TEXT,
  signature TEXT,
  is_primary INTEGER NOT NULL DEFAULT 0,
  is_default INTEGER NOT NULL DEFAULT 0,
  sort_order INTEGER NOT NULL DEFAULT 0,
  UNIQUE (account_id, email)
);
"#;

/// People from each account's Google Contacts (`saved`) and Gmail's
/// automatic "other contacts" (`other`), for address suggestions.
pub const MIGRATION_V8: &str = r#"
CREATE TABLE google_contacts (
  id INTEGER PRIMARY KEY,
  account_id INTEGER NOT NULL REFERENCES accounts(id) ON DELETE CASCADE,
  email TEXT NOT NULL COLLATE NOCASE,
  name TEXT,
  kind TEXT NOT NULL CHECK (kind IN ('saved', 'other')),
  UNIQUE (account_id, email, kind)
);
"#;

/// Conversations Gmail's own search matched (`q=`), per account and search
/// text, so the Search view shows them even when the match was in a part
/// the app hasn't downloaded (like the body).
pub const MIGRATION_V9: &str = r#"
CREATE TABLE search_hits (
  id INTEGER PRIMARY KEY,
  account_id INTEGER NOT NULL,
  query TEXT NOT NULL,
  thread_id INTEGER NOT NULL,
  UNIQUE (account_id, query, thread_id),
  FOREIGN KEY (account_id, thread_id) REFERENCES threads (account_id, id) ON DELETE CASCADE
);
"#;

/// Each sender in a thread's list row now says whether they have unread
/// mail in it (bold in the list, as in Gmail). Rebuild every thread's
/// sender list with that flag, keeping the order senders first wrote in.
pub const MIGRATION_V10: &str = r#"
UPDATE threads SET senders_json = COALESCE((
  SELECT json_group_array(json_object('name', name, 'email', email, 'unread', json(unread)))
  FROM (
    SELECT m.from_name AS name, m.from_email AS email, MIN(m.internal_date) AS first,
           CASE WHEN MAX(EXISTS (SELECT 1 FROM message_labels ml JOIN labels l ON l.id = ml.label_id
                                 WHERE ml.message_id = m.id AND l.gmail_label_id = 'UNREAD'))
                THEN 'true' ELSE 'false' END AS unread
    FROM messages m
    WHERE m.thread_id = threads.id AND m.from_email != ''
    GROUP BY lower(m.from_email)
    ORDER BY first
  )
), '[]');
"#;

/// App-wide settings from the Settings page that Rust acts on (see
/// `crate::settings`), stored as JSON under a key so new settings need no
/// migration.
pub const MIGRATION_V11: &str = r#"
CREATE TABLE app_settings (
  key TEXT PRIMARY KEY,
  value TEXT NOT NULL
);
"#;

/// The Google permissions each account's sign-in carries (space-separated,
/// as Google reports them on sign-in and every token refresh), so features
/// needing a newer permission can ask the account to sign in again. NULL
/// until the first refresh after updating.
pub const MIGRATION_V12: &str = r#"
ALTER TABLE accounts ADD COLUMN granted_scopes TEXT;
"#;

/// A message's calendar part (meeting invitations), kept with its body.
/// `calendar_read` says the body was read looking for one, so `calendar`
/// NULL means "none" rather than "not looked at" (bodies cached earlier).
pub const MIGRATION_V13: &str = r#"
ALTER TABLE message_bodies ADD COLUMN calendar TEXT;
ALTER TABLE message_bodies ADD COLUMN calendar_read INTEGER NOT NULL DEFAULT 0;
"#;

/// Remote images downloaded when mail arrives (`mail::prefetch`), so
/// opening an email doesn't tell its sender when. Keyed by address, not by
/// account: the same image is the same file whichever account received it
/// (per account since `MIGRATION_V21`). The bytes are files named by `id` in the image cache folder.
/// `images_prefetched` marks bodies already handled (fetched, or opened
/// first, when images load live anyway).
pub const MIGRATION_V14: &str = r#"
CREATE TABLE image_cache (
  id INTEGER PRIMARY KEY,
  url TEXT NOT NULL UNIQUE,
  mime TEXT NOT NULL,
  size INTEGER NOT NULL,
  fetched_at INTEGER NOT NULL,
  used_at INTEGER NOT NULL
);
ALTER TABLE message_bodies ADD COLUMN images_prefetched INTEGER NOT NULL DEFAULT 0;
"#;

/// AI (AI Spike). `ai_summaries` caches each conversation's summaries:
/// `line` for the list, `full` for above the opened conversation. A
/// summary is current while the conversation's newest message is still
/// `newest_message_id`. `ai_usage` records each request's size and cost,
/// never its content; it describes this Mac's use, not mail, so it has no
/// account.
pub const MIGRATION_V15: &str = r#"
CREATE TABLE ai_summaries (
  id INTEGER PRIMARY KEY,
  account_id INTEGER NOT NULL,
  thread_id INTEGER NOT NULL,
  kind TEXT NOT NULL CHECK (kind IN ('line', 'full')),
  provider TEXT NOT NULL,
  newest_message_id INTEGER NOT NULL,
  text TEXT NOT NULL,
  created_at INTEGER NOT NULL,
  UNIQUE (account_id, thread_id, kind),
  FOREIGN KEY (account_id, thread_id) REFERENCES threads (account_id, id) ON DELETE CASCADE
);

CREATE TABLE ai_usage (
  id INTEGER PRIMARY KEY,
  at INTEGER NOT NULL,
  provider TEXT NOT NULL,
  purpose TEXT NOT NULL,
  ok INTEGER NOT NULL,
  input_tokens INTEGER NOT NULL DEFAULT 0,
  output_tokens INTEGER NOT NULL DEFAULT 0,
  cost_usd REAL
);
CREATE INDEX ai_usage_by_time ON ai_usage (at);
"#;

/// The writing assistant's suggestion chips per conversation (AI Spike),
/// kept like summaries: current while the conversation's newest message is
/// still `newest_message_id`. `forward` separates a forward's chips from a
/// reply's. `ideas` is a JSON array of strings.
pub const MIGRATION_V16: &str = r#"
CREATE TABLE ai_reply_ideas (
  id INTEGER PRIMARY KEY,
  account_id INTEGER NOT NULL,
  thread_id INTEGER NOT NULL,
  forward INTEGER NOT NULL,
  newest_message_id INTEGER NOT NULL,
  ideas TEXT NOT NULL,
  created_at INTEGER NOT NULL,
  UNIQUE (account_id, thread_id, forward),
  FOREIGN KEY (account_id, thread_id) REFERENCES threads (account_id, id) ON DELETE CASCADE
);
"#;

/// Senders whose emails open with their original colors on the white card
/// (the reader's "Original colors"), kept by address like
/// `sender_image_prefs`: it describes a sender, not mailbox data.
pub const MIGRATION_V17: &str = r#"
CREATE TABLE sender_color_prefs (
  sender_email TEXT PRIMARY KEY COLLATE NOCASE,
  updated_at INTEGER NOT NULL
);
"#;

/// What AI apps asked of the MCP server (AI Spike 2): which tool, for
/// which account and conversation, and a line about it (the search words,
/// how many results), never email content. Kept 30 days (`mcp::log`).
pub const MIGRATION_V18: &str = r#"
CREATE TABLE mcp_log (
  id INTEGER PRIMARY KEY,
  at INTEGER NOT NULL,
  client TEXT NOT NULL,
  tool TEXT NOT NULL,
  account_id INTEGER REFERENCES accounts (id) ON DELETE CASCADE,
  thread_id INTEGER,
  detail TEXT NOT NULL,
  ok INTEGER NOT NULL
);
CREATE INDEX mcp_log_by_time ON mcp_log (at);
"#;

/// Account IDs are never reused. `accounts.id` alone hands a removed
/// account's ID to the next one added, and anything still keyed by it
/// (AI apps' access in the settings, say) would quietly apply to a
/// different mailbox. `account_id_seq` holds the highest ID ever given out
/// (`accounts::upsert`). Grants for accounts already removed are dropped,
/// so none can carry over.
pub const MIGRATION_V19: &str = r#"
CREATE TABLE account_id_seq (last INTEGER NOT NULL);
INSERT INTO account_id_seq (last) SELECT COALESCE(MAX(id), 0) FROM accounts;
UPDATE app_settings SET value = json_set(value,
  '$.mcp.read', json((SELECT json_group_array(j.value) FROM json_each(app_settings.value, '$.mcp.read') j
                      WHERE j.value IN (SELECT id FROM accounts))),
  '$.mcp.drafts', json((SELECT json_group_array(j.value) FROM json_each(app_settings.value, '$.mcp.drafts') j
                        WHERE j.value IN (SELECT id FROM accounts))))
WHERE key = 'app' AND json_valid(value) AND json_type(value, '$.mcp') = 'object';
"#;

/// Gmail's search hits are kept apart for searches that took in Spam and
/// Trash now (`query::search_key`, code review R4-01). Hits saved before
/// can't be told apart, so they go: they're a cache, filled again the
/// next time Gmail is searched.
pub const MIGRATION_V20: &str = r#"
DELETE FROM search_hits;
"#;

/// The image cache is kept per account (it was shared by address): each
/// account's copies live in its own folder, so removing the account deletes
/// its rows with it (`ON DELETE CASCADE`) and its folder, and nothing is
/// keyed by an address alone. The cache held in the old shape can't be told
/// apart by account, so it goes: it is a cache, and the images of that mail
/// load live as an evicted image does (the old files are swept at start-up).
pub const MIGRATION_V21: &str = r#"
DROP TABLE image_cache;
CREATE TABLE image_cache (
  id INTEGER PRIMARY KEY,
  account_id INTEGER NOT NULL REFERENCES accounts(id) ON DELETE CASCADE,
  url TEXT NOT NULL,
  mime TEXT NOT NULL,
  size INTEGER NOT NULL,
  fetched_at INTEGER NOT NULL,
  used_at INTEGER NOT NULL,
  UNIQUE (account_id, url)
);
"#;

/// Each label's visibility, as Gmail keeps it: in the label list (the
/// sidebar: `labelShow`, `labelShowIfUnread`, `labelHide`) and on
/// conversations in the message list (`show`, `hide`). Gmail's defaults
/// until the next label sync fills them in. `labels_synced_at`: when the
/// account's labels were last read, so syncs read them again now and then
/// (a label recolored or hidden in Gmail leaves no history to notice).
pub const MIGRATION_V22: &str = r#"
ALTER TABLE labels ADD COLUMN list_visibility TEXT NOT NULL DEFAULT 'labelShow';
ALTER TABLE labels ADD COLUMN message_visibility TEXT NOT NULL DEFAULT 'show';
ALTER TABLE sync_state ADD COLUMN labels_synced_at INTEGER NOT NULL DEFAULT 0;
"#;

/// Addresses removed from compose's suggestions (`compose::contacts`),
/// kept by address for every account, like `sender_image_prefs`: Google's
/// contacts aren't changed (that would need a permission the app doesn't
/// ask for), so this is the app's own list. Settings → Composing brings one
/// back.
pub const MIGRATION_V23: &str = r#"
CREATE TABLE hidden_contacts (
  email TEXT PRIMARY KEY COLLATE NOCASE,
  hidden_at INTEGER NOT NULL
);
"#;

/// List summaries written before the list line's prompt and check were
/// fixed (2026-11-21) can carry words from the old instructions, field
/// labels, or codes and dates the email doesn't have, and stay current
/// until the conversation gets a new message. They go: they're a cache,
/// written again for the rows on screen. The app's fixed "Sign-in code"
/// line goes too, as a model's line could read the same; writing it again
/// asks no model. Full summaries stay.
pub const MIGRATION_V24: &str = r#"
DELETE FROM ai_summaries WHERE kind = 'line';
"#;

/// List summaries written before the line's check learned to drop a claim
/// that something was done (2026-11-22: "stay confirmed" for a trip the
/// reader was only asked to book) go too, for the same reasons as
/// `MIGRATION_V24`.
pub const MIGRATION_V25: &str = r#"
DELETE FROM ai_summaries WHERE kind = 'line';
"#;

/// Emails and conversations never get an ID that was used before. SQLite
/// gives a new row the highest ID plus one, so the ID of a deleted row
/// that was the highest came back for the next one, perhaps another
/// account's: code that read an ID, waited on Gmail and then wrote by it
/// could write onto the wrong email (backlog, 2026-11-27). `row_ids` keeps
/// the highest ID ever deleted from each table (only when a delete beats
/// it, so a large delete costs little), and inserts take one past both
/// that and the highest there is (`store::NEXT_MESSAGE_ID`,
/// `store::NEXT_THREAD_ID`). As SQLite's AUTOINCREMENT does, without
/// rebuilding the tables. Account IDs do the same with a counter written
/// at every insert (`MIGRATION_V19`); emails arrive by the thousand, so
/// here only a delete that beats the mark writes. A cache from before
/// starts with no mark, which is right: what it reused before can't be
/// undone, and from now on nothing is. An insert that would take a used
/// ID anyway is refused (`*_refuse_used_id`): a copy of the app from before
/// this, open on the same cache (a development build beside the installed
/// app), still inserts the SQLite way, and its sync then fails rather than
/// write onto another email. And the marks can't be deleted
/// (`row_ids_stay` skips the delete without an error), so that copy's
/// Delete all data, which empties every table it doesn't know, leaves them.
/// `IF NOT EXISTS`, as the upgrade tests run migrations again on a database
/// that has them.
pub const MIGRATION_V26: &str = r#"
CREATE TABLE IF NOT EXISTS row_ids (
  name TEXT PRIMARY KEY,
  last INTEGER NOT NULL
);
CREATE TRIGGER IF NOT EXISTS messages_keep_last_id AFTER DELETE ON messages
WHEN OLD.id > COALESCE((SELECT last FROM row_ids WHERE name = 'messages'), 0)
BEGIN
  INSERT INTO row_ids (name, last) VALUES ('messages', OLD.id)
  ON CONFLICT (name) DO UPDATE SET last = excluded.last;
END;
CREATE TRIGGER IF NOT EXISTS threads_keep_last_id AFTER DELETE ON threads
WHEN OLD.id > COALESCE((SELECT last FROM row_ids WHERE name = 'threads'), 0)
BEGIN
  INSERT INTO row_ids (name, last) VALUES ('threads', OLD.id)
  ON CONFLICT (name) DO UPDATE SET last = excluded.last;
END;
CREATE TRIGGER IF NOT EXISTS row_ids_stay BEFORE DELETE ON row_ids
BEGIN
  SELECT RAISE(IGNORE);
END;
CREATE TRIGGER IF NOT EXISTS messages_refuse_used_id AFTER INSERT ON messages
WHEN NEW.id <= COALESCE((SELECT last FROM row_ids WHERE name = 'messages'), 0)
BEGIN
  SELECT RAISE(ABORT, 'a deleted email''s ID');
END;
CREATE TRIGGER IF NOT EXISTS threads_refuse_used_id AFTER INSERT ON threads
WHEN NEW.id <= COALESCE((SELECT last FROM row_ids WHERE name = 'threads'), 0)
BEGIN
  SELECT RAISE(ABORT, 'a deleted conversation''s ID');
END;
"#;

/// Templates (`crate::templates`): the owner's own writing, kept on this
/// computer and shared by every account, so no `account_id` (removing an
/// account keeps them; Delete all data empties the table). People and
/// fields are JSON, read and written whole with the template. `name_key`
/// is the name in lower case (Rust's, so beyond ASCII too), unique, since
/// ⌘K lists templates by name. AUTOINCREMENT, so a deleted template's ID
/// never comes back for another: an editor left open on it, or another
/// copy of the app, can't save over a different template.
pub const MIGRATION_V27: &str = r#"
CREATE TABLE templates (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  name TEXT NOT NULL,
  name_key TEXT NOT NULL UNIQUE,
  from_address TEXT,
  to_json TEXT NOT NULL DEFAULT '[]',
  cc_json TEXT NOT NULL DEFAULT '[]',
  bcc_json TEXT NOT NULL DEFAULT '[]',
  subject TEXT NOT NULL DEFAULT '',
  body TEXT NOT NULL DEFAULT '',
  fields_json TEXT NOT NULL DEFAULT '[]',
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL,
  used_at INTEGER
);
"#;

/// Bodies cached before `gmail::parse` read UTF-8 under a single-byte
/// header as UTF-8 were decoded twice, so they show `Â ` for a
/// non-breaking space, `Ã—` for `×`, `â€™` for `’`; an inline calendar
/// part kept with the body (`calendar`) went through the same decoder.
/// Mark the cached bodies that look like that as not fetched, the same way
/// `PARTS_VERSION` refreshes old bodies: each is fetched again when it's
/// next opened or prefetched, and its search text is replaced then. A
/// calendar part that looks like it is also marked as not read, so
/// `calendar::invite_for` doesn't show it before then. The pattern is `Â`,
/// `Ã` or `Å` (UTF-8 lead bytes C2, C3, C5 read as Windows-1252) followed
/// by a continuation byte read the same way (U+0080–U+00BF or one of
/// Windows-1252's characters for 0x80–0x9F), or `â` followed by `€` or
/// `„` (lead E2: curly quotes, dashes, ™). Other lead bytes aren't looked
/// for. A body that only looks like it is fetched again for nothing.
pub const MIGRATION_V28: &str = concat!(
    "UPDATE message_bodies SET parts_version = 0, calendar_read = 0 WHERE calendar_read AND (",
    "calendar GLOB '*[ÂÃÅ][\u{80}-¿€‚ƒ„…†‡ˆ‰Š‹ŒŽ‘’“”•–—˜™š›œžŸ]*' ",
    "OR calendar GLOB '*â[€„]*');\n",
    "UPDATE message_bodies SET parts_version = 0 WHERE parts_version > 0 AND (",
    "html GLOB '*[ÂÃÅ][\u{80}-¿€‚ƒ„…†‡ˆ‰Š‹ŒŽ‘’“”•–—˜™š›œžŸ]*' ",
    "OR text GLOB '*[ÂÃÅ][\u{80}-¿€‚ƒ„…†‡ˆ‰Š‹ŒŽ‘’“”•–—˜™š›œžŸ]*' ",
    "OR html GLOB '*â[€„]*' OR text GLOB '*â[€„]*');"
);

/// Saved searches (`crate::saved_searches`): searches kept in the sidebar,
/// on this computer only (Gmail's API has no saved searches). A folder
/// covers every account (`account_id` NULL) or one, and goes with that
/// account. `position` is the sidebar's order. AUTOINCREMENT, so a deleted
/// folder's ID never comes back for another, and Undo can put it back with
/// its own. `IF NOT EXISTS`, as the upgrade tests run migrations again on a
/// database that has them.
pub const MIGRATION_V29: &str = r#"
CREATE TABLE IF NOT EXISTS saved_searches (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  name TEXT NOT NULL,
  query TEXT NOT NULL,
  account_id INTEGER REFERENCES accounts(id) ON DELETE CASCADE,
  count TEXT NOT NULL DEFAULT 'unread',
  position INTEGER NOT NULL,
  created_at INTEGER NOT NULL
);
"#;

/// Messages by account and date, for reading an account's mail near a
/// given day (the shipment card's other emails, `mail::shipment::join`).
pub const MIGRATION_V30: &str = r#"
CREATE INDEX IF NOT EXISTS messages_by_account_date ON messages (account_id, internal_date);
"#;

/// Bodies cached before `gmail::parse` read UTF-8 under a multi-byte
/// header (Shift_JIS, EUC-JP, GBK, Big5, EUC-KR, ISO-2022-JP…) as UTF-8
/// were decoded by the header, which turns the text into other Chinese,
/// Japanese or Korean characters, or into U+FFFD where a byte made no
/// character (#380). Mark the cached bodies with any of those as not
/// fetched, as `MIGRATION_V28` does: each is fetched again when it's next
/// opened or prefetched. Mail in those languages that was read right is
/// fetched again too, as the stored text can't tell which was which;
/// other mail isn't. The characters are CJK (U+2E80–U+9FFF: radicals,
/// kana, ideographs), Hangul syllables (U+AC00–U+D7AF), compatibility
/// ideographs (U+F900–U+FAFF), half-width katakana (U+FF61–U+FF9F) and
/// U+FFFD. A calendar part is marked as not read too, as in V28.
///
/// The test is `cjk_or_replacement` (`db::register_migration_functions`),
/// a Rust function: it runs at startup, before the window shows, over every
/// cached body, and SQLite's `GLOB` with a character class (what beta.5
/// shipped) took seconds on a large cache. It marks the same bodies.
pub const MIGRATION_V31: &str = concat!(
    "UPDATE message_bodies SET parts_version = 0, calendar_read = 0 WHERE calendar_read AND ",
    "cjk_or_replacement(calendar);\n",
    "UPDATE message_bodies SET parts_version = 0 WHERE parts_version > 0 AND (",
    "cjk_or_replacement(html) OR cjk_or_replacement(text));"
);

/// Senders whose emails open adapted to the theme, chosen in the reader
/// ("Adapted colors"), so the choice wins over Settings → Viewing → Email
/// colors on "Original" (#418). Kept apart from `sender_color_prefs`, whose
/// rows still mean "Original", so an older build reading the database sees
/// what it always did; when both tables hold a sender (an older build chose
/// "Original" again), the newer row wins (`store::sender_color_choice`).
pub const MIGRATION_V32: &str = r#"
CREATE TABLE IF NOT EXISTS sender_color_adapted (
  sender_email TEXT PRIMARY KEY COLLATE NOCASE,
  updated_at INTEGER NOT NULL
);
"#;

/// Each account's writing style for the AI writing assistant (Settings →
/// AI → Writing style): how drafts from that account should sound, in the
/// owner's words. Empty is no style (the assistant's own default). Kept on
/// the account's row, so removing the account removes it.
pub const MIGRATION_V33: &str = r#"
ALTER TABLE accounts ADD COLUMN writing_style TEXT NOT NULL DEFAULT '';
"#;

/// Addresses sent through the person's own mail server (`crate::smtp`).
/// Each belongs to a Gmail account and goes with it; the password is in
/// the keychain under `password_ref`, a random reference made for each
/// password saved (`smtp::password_key`), so no two passwords share an
/// entry, even after the cache is replaced and row IDs start over. The
/// password goes in before the row names it, so a row and the password it
/// names always go together. AUTOINCREMENT still keeps IDs from being
/// reused. `is_default` makes it
/// the account's From for new mail in the app, over Gmail's default.
///
/// `smtp_sent_copies` holds a message the server took but Gmail's Sent
/// hasn't been given yet (`messages.insert` failed): the whole message,
/// as sent, with its Bcc, kept until the copy is made.
pub const MIGRATION_V34: &str = r#"
CREATE TABLE IF NOT EXISTS smtp_identities (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  account_id INTEGER NOT NULL REFERENCES accounts(id) ON DELETE CASCADE,
  email TEXT NOT NULL COLLATE NOCASE,
  display_name TEXT,
  reply_to TEXT,
  host TEXT NOT NULL,
  port INTEGER NOT NULL CHECK (port BETWEEN 1 AND 65535),
  security TEXT NOT NULL CHECK (security IN ('tls', 'starttls')),
  username TEXT NOT NULL,
  is_default INTEGER NOT NULL DEFAULT 0,
  password_ref TEXT NOT NULL,
  created_at INTEGER NOT NULL,
  UNIQUE (account_id, email)
);
CREATE TABLE IF NOT EXISTS smtp_sent_copies (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  account_id INTEGER NOT NULL REFERENCES accounts(id) ON DELETE CASCADE,
  raw BLOB NOT NULL,
  gmail_thread_id TEXT,
  attempts INTEGER NOT NULL DEFAULT 0,
  created_at INTEGER NOT NULL
);
"#;

/// The Bcc of an email you sent, which Gmail keeps on your own sent copy,
/// for the reader's Details. NULL means "not known yet": the email was
/// synced before sync asked for Bcc. It's filled in when its Details are
/// opened (`compose::message_bcc`), not all at once, which would cost a
/// request for every cached sent email.
pub const MIGRATION_V35: &str = r#"
ALTER TABLE messages ADD COLUMN bcc_json TEXT;
"#;

/// The paid option's license on this device (`license`): one row at most.
/// The key itself is in the keychain, never here. Times are milliseconds
/// since 1970.
pub const MIGRATION_V36: &str = r#"
CREATE TABLE IF NOT EXISTS license (
  id INTEGER PRIMARY KEY CHECK (id = 1),
  api TEXT NOT NULL,
  organization_id TEXT NOT NULL,
  activation_id TEXT NOT NULL,
  display_key TEXT NOT NULL,
  granted_at INTEGER NOT NULL,
  checked_at INTEGER NOT NULL,
  answer TEXT NOT NULL CHECK (answer IN ('granted', 'refused', 'unreachable')),
  seen_at INTEGER NOT NULL
);
"#;

/// What Settings → Subscription shows of the license, from the store's last
/// yes: the email address it was bought with, and how many computers it
/// covers (NULL: not known, or no limit).
pub const MIGRATION_V37: &str = r#"
ALTER TABLE license ADD COLUMN email TEXT;
ALTER TABLE license ADD COLUMN device_limit INTEGER;
"#;

/// Unsubscribing from mailing lists (`unsubscribe`). `messages.list_json`
/// holds what an email's list headers say (`unsubscribe::ListHeaders`);
/// NULL means "not known yet": synced before sync asked for them, and
/// filled in when the email opens. `unsubscribed` remembers each list left
/// from this computer, per account (a list is joined by an address), so
/// its emails say "Unsubscribed" instead of offering it again.
pub const MIGRATION_V38: &str = r#"
ALTER TABLE messages ADD COLUMN list_json TEXT;

CREATE TABLE IF NOT EXISTS unsubscribed (
  account_id INTEGER NOT NULL REFERENCES accounts(id) ON DELETE CASCADE,
  list_key TEXT NOT NULL,
  unsubscribed_at INTEGER NOT NULL,
  PRIMARY KEY (account_id, list_key)
);
"#;

/// An account moving to the other route (docs/PAID.md → Switching route):
/// the client its saved sign-in belongs to, until it signs in on the new
/// one (`oauth_client`). That old sign-in is then revoked. Null when the
/// saved sign-in is `oauth_client`'s.
pub const MIGRATION_V39: &str = r#"
ALTER TABLE accounts ADD COLUMN moving_from TEXT;
"#;

/// Translations shown above an email (`ai::translations`), kept so they
/// show again after the app restarts: one per email, the latest asked for
/// (of a selection or of the whole email). The text translated isn't kept,
/// since nothing shows it. Deleted when the card is closed, and like saved
/// summaries (Settings → AI → Keep saved summaries, Clear).
pub const MIGRATION_V40: &str = r#"
CREATE TABLE IF NOT EXISTS ai_translations (
  id INTEGER PRIMARY KEY,
  account_id INTEGER NOT NULL,
  message_id INTEGER NOT NULL,
  text TEXT NOT NULL,
  source TEXT,
  by_name TEXT NOT NULL,
  created_at INTEGER NOT NULL,
  UNIQUE (account_id, message_id),
  FOREIGN KEY (account_id, message_id) REFERENCES messages (account_id, id) ON DELETE CASCADE
);
"#;

/// Contact photos (`contact_photos`): the address of each Google contact's
/// own photo (none for the letter Google draws for people without one), and
/// a copy of each photo, downloaded once per address so showing it makes no
/// request. One per account and address; a new photo replaces the old one
/// under a new `id`, which the window uses to know it changed.
pub const MIGRATION_V41: &str = r#"
ALTER TABLE google_contacts ADD COLUMN photo_url TEXT;
CREATE TABLE IF NOT EXISTS contact_photos (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  account_id INTEGER NOT NULL REFERENCES accounts(id) ON DELETE CASCADE,
  email TEXT NOT NULL COLLATE NOCASE,
  url TEXT NOT NULL,
  mime TEXT NOT NULL,
  data BLOB NOT NULL,
  UNIQUE (account_id, email)
);
"#;

/// Imports of an Apple Mail export into Gmail (`import`). `imports` is one
/// import: the account, what was picked, its options, where it stands and
/// whether the export has been read (`prepared`). `import_mailboxes` are the
/// mailboxes chosen, with the label each gets and running counts for the
/// progress. `import_items` is each email's place in its mbox file, a
/// fingerprint of its bytes and its state (`pending`, `sending` once Gmail
/// gave it an upload address, `done` with Gmail's ID, `skipped` with why).
/// These go when the person closes the import's report.
/// `imported_emails` keeps, per account, the fingerprint of each email
/// imported and Gmail's ID for it, so no email is ever imported twice, and
/// `import_uploads` the address of an upload begun and not yet known to
/// have ended, so a later run (of this import or another) asks Gmail how it
/// ended before sending the email again. Both go with the account.
pub const MIGRATION_V42: &str = r#"
CREATE TABLE IF NOT EXISTS imports (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  account_id INTEGER NOT NULL REFERENCES accounts(id) ON DELETE CASCADE,
  source TEXT NOT NULL,
  options_json TEXT NOT NULL,
  state TEXT NOT NULL,
  pause_reason TEXT,
  pause_detail TEXT,
  prepared INTEGER NOT NULL DEFAULT 0,
  prepared_bytes INTEGER NOT NULL DEFAULT 0,
  started_at INTEGER NOT NULL,
  finished_at INTEGER
);
CREATE TABLE IF NOT EXISTS import_mailboxes (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  import_id INTEGER NOT NULL REFERENCES imports(id) ON DELETE CASCADE,
  position INTEGER NOT NULL,
  path_json TEXT NOT NULL,
  file TEXT NOT NULL,
  label TEXT,
  inbox INTEGER NOT NULL,
  label_id TEXT,
  emails INTEGER NOT NULL DEFAULT 0,
  bytes INTEGER NOT NULL DEFAULT 0,
  done INTEGER NOT NULL DEFAULT 0,
  skipped INTEGER NOT NULL DEFAULT 0,
  bytes_done INTEGER NOT NULL DEFAULT 0
);
CREATE TABLE IF NOT EXISTS import_items (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  import_id INTEGER NOT NULL REFERENCES imports(id) ON DELETE CASCADE,
  mailbox_id INTEGER NOT NULL REFERENCES import_mailboxes(id) ON DELETE CASCADE,
  position INTEGER NOT NULL,
  byte_start INTEGER NOT NULL,
  byte_len INTEGER NOT NULL,
  digest BLOB NOT NULL,
  state TEXT NOT NULL,
  gmail_id TEXT,
  skip_reason TEXT,
  skip_detail TEXT
);
CREATE INDEX IF NOT EXISTS import_items_next ON import_items (import_id, position)
  WHERE state IN ('pending', 'sending');
CREATE INDEX IF NOT EXISTS import_items_mailbox ON import_items (mailbox_id);
CREATE TABLE IF NOT EXISTS imported_emails (
  account_id INTEGER NOT NULL REFERENCES accounts(id) ON DELETE CASCADE,
  digest BLOB NOT NULL,
  gmail_message_id TEXT NOT NULL,
  PRIMARY KEY (account_id, digest)
);
CREATE TABLE IF NOT EXISTS import_uploads (
  account_id INTEGER NOT NULL REFERENCES accounts(id) ON DELETE CASCADE,
  digest BLOB NOT NULL,
  upload_url TEXT NOT NULL,
  PRIMARY KEY (account_id, digest)
);
"#;

/// An email skipped for having no `From` header can be imported with a
/// stand-in sender when the person asks (`import::sender`): `add_sender`
/// marks it. An upload begun from here on sends the email as the run now
/// shapes it (one sender: `import::sender`); `shaped` marks it, so an
/// upload an earlier version began goes on with the bytes it began with.
/// An empty email an earlier version listed as refused, with its own
/// words, gets the reason it now has, so a report kept across the update
/// doesn't name Gmail for it.
pub const MIGRATION_V43: &str = r#"
ALTER TABLE import_items ADD COLUMN add_sender INTEGER NOT NULL DEFAULT 0;
ALTER TABLE import_uploads ADD COLUMN shaped INTEGER NOT NULL DEFAULT 0;
UPDATE import_items SET skip_reason = 'empty', skip_detail = NULL
  WHERE state = 'skipped' AND skip_reason = 'refused' AND skip_detail = 'The email is empty.';
CREATE INDEX IF NOT EXISTS import_items_mailbox_left ON import_items (mailbox_id)
  WHERE state IN ('pending', 'sending');
"#;

/// Messages being written that can't be saved to Gmail until the app is
/// updated (`compose::kept`), as the window's own JSON. In the encrypted
/// cache, only until Gmail has them; they go with their account.
///
/// Drafts and attachments never get an ID that was used before either, as
/// emails and conversations (`MIGRATION_V26`): a message being written holds
/// theirs, for as long as it's open or kept, and one deleted meanwhile must
/// not come to mean another account's. Unlike there, an insert that would
/// reuse one isn't refused: an older version on this cache must still sync.
pub const MIGRATION_V44: &str = r#"
CREATE TABLE IF NOT EXISTS kept_drafts (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  account_id INTEGER NOT NULL REFERENCES accounts(id) ON DELETE CASCADE,
  draft_json TEXT NOT NULL,
  -- The rows it refers to (`compose::kept::DraftRefs`).
  refs_json TEXT NOT NULL
);
CREATE TRIGGER IF NOT EXISTS drafts_keep_last_id AFTER DELETE ON drafts
WHEN OLD.id > COALESCE((SELECT last FROM row_ids WHERE name = 'drafts'), 0)
BEGIN
  INSERT INTO row_ids (name, last) VALUES ('drafts', OLD.id)
  ON CONFLICT (name) DO UPDATE SET last = excluded.last;
END;
CREATE TRIGGER IF NOT EXISTS attachments_keep_last_id AFTER DELETE ON attachments
WHEN OLD.id > COALESCE((SELECT last FROM row_ids WHERE name = 'attachments'), 0)
BEGIN
  INSERT INTO row_ids (name, last) VALUES ('attachments', OLD.id)
  ON CONFLICT (name) DO UPDATE SET last = excluded.last;
END;
"#;

/// Tasks made from emails (`email_tasks`), which the email then shows. A
/// task waits here (`waiting`) for the seconds it can be undone in, so
/// quitting doesn't lose it; it is `sending` while the task app is asked,
/// then `added`, with the app's own ID for it. One that wasn't added is
/// `failed`, or `unsure` when it may have been, with the reason in `error`,
/// until its form is sent again or closed. The notes go once it's added,
/// since nothing shows them. Filed under Gmail's ID for the email, so
/// emptying the cached mail keeps them; they go with their account.
pub const MIGRATION_V45: &str = r#"
CREATE TABLE IF NOT EXISTS email_tasks (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  account_id INTEGER NOT NULL REFERENCES accounts(id) ON DELETE CASCADE,
  gmail_message_id TEXT NOT NULL,
  app TEXT NOT NULL,
  title TEXT NOT NULL,
  due TEXT,
  notes TEXT NOT NULL DEFAULT '',
  link INTEGER NOT NULL DEFAULT 1,
  state TEXT NOT NULL CHECK (state IN ('waiting', 'sending', 'failed', 'unsure', 'added')),
  app_task_id TEXT,
  error TEXT,
  created_at INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS email_tasks_email ON email_tasks (account_id, gmail_message_id);
"#;

/// Calendar events made from emails (`email_events`), which the email then
/// shows, keyed by the email's Gmail ID as tasks are. `event_id` is the ID
/// the app gives the event in Google Calendar; `resent` marks one whose form
/// was sent before, so what may be there already is updated.
pub const MIGRATION_V46: &str = r#"
CREATE TABLE IF NOT EXISTS email_events (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  account_id INTEGER NOT NULL REFERENCES accounts(id) ON DELETE CASCADE,
  gmail_message_id TEXT NOT NULL,
  event_id TEXT NOT NULL,
  resent INTEGER NOT NULL DEFAULT 0,
  title TEXT NOT NULL,
  date TEXT NOT NULL,
  starts TEXT,
  ends TEXT,
  place TEXT NOT NULL DEFAULT '',
  guests TEXT NOT NULL DEFAULT '[]',
  invite INTEGER NOT NULL DEFAULT 0,
  notes TEXT NOT NULL DEFAULT '',
  link INTEGER NOT NULL DEFAULT 1,
  state TEXT NOT NULL CHECK (state IN ('waiting', 'sending', 'failed', 'added')),
  web_link TEXT,
  error TEXT,
  needs_sign_in INTEGER NOT NULL DEFAULT 0,
  created_at INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS email_events_email ON email_events (account_id, gmail_message_id);
"#;

/// Emails whose nudge was dismissed ("No reply needed", "Stop waiting";
/// `nudges::dismiss`), by Gmail's ID, so it holds after a full resync.
pub const MIGRATION_V47: &str = r#"
CREATE TABLE IF NOT EXISTS nudges_dismissed (
  account_id INTEGER NOT NULL REFERENCES accounts(id) ON DELETE CASCADE,
  gmail_message_id TEXT NOT NULL,
  dismissed_at INTEGER NOT NULL,
  PRIMARY KEY (account_id, gmail_message_id)
);
"#;

/// Whether an account's new mail and sign-outs show notifications
/// (Settings → Accounts → Notifications). Kept on the account's row, so
/// removing the account removes it.
pub const MIGRATION_V48: &str = r#"
ALTER TABLE accounts ADD COLUMN notifications INTEGER NOT NULL DEFAULT 1;
"#;

/// Whether an account's mail is in the folders of All accounts (Settings →
/// Accounts → Show in All accounts).
pub const MIGRATION_V49: &str = r#"
ALTER TABLE accounts ADD COLUMN in_all INTEGER NOT NULL DEFAULT 1;
"#;

/// Whether an account is in use (Settings → Accounts → Use this account).
/// One that's off keeps its sign-in and its mail here, and does nothing.
pub const MIGRATION_V50: &str = r#"
ALTER TABLE accounts ADD COLUMN active INTEGER NOT NULL DEFAULT 1;
"#;

/// The emoji of an email that's one of Gmail's reactions (`mail::reaction`),
/// read with its body. On the message, as a body's row can be large and every
/// open of a conversation reads this. Reactions cached before this are
/// fetched once more, found by the text Gmail gives apps that don't show them
/// (in English; one in another language stays an ordinary email).
pub const MIGRATION_V51: &str = r#"
ALTER TABLE messages ADD COLUMN reaction TEXT;
UPDATE message_bodies SET parts_version = 0
WHERE message_id IN (SELECT id FROM messages WHERE snippet LIKE '%reacted via Gmail%');
"#;

/// Emails whose warning about the sender or a link was dismissed
/// (`mail::suspicious::dismiss`), by Gmail's ID, so it holds after a full
/// resync.
pub const MIGRATION_V52: &str = r#"
CREATE TABLE IF NOT EXISTS suspicions_dismissed (
  account_id INTEGER NOT NULL REFERENCES accounts(id) ON DELETE CASCADE,
  gmail_message_id TEXT NOT NULL,
  PRIMARY KEY (account_id, gmail_message_id)
);
"#;

/// The note on a saved draft whose sending broke off once it may have gone
/// (`compose::note_maybe_sent`), so it's still there when the draft is
/// opened again.
pub const MIGRATION_V53: &str = r#"
ALTER TABLE drafts ADD COLUMN maybe_sent TEXT;
"#;

/// The last day of a calendar event made from an email (`email_events`),
/// which can be over several. Until then one that ended before it started
/// ended the next day.
pub const MIGRATION_V54: &str = r#"
ALTER TABLE email_events ADD COLUMN last_date TEXT NOT NULL DEFAULT '';
UPDATE email_events SET last_date =
  CASE WHEN ends < starts THEN COALESCE(date(date, '+1 day'), date) ELSE date END;
"#;

/// Which of an account's new mail notifies (Settings → Notifications →
/// Notify about), on the account's row, starting as the one choice for all
/// accounts that the settings held before (`AppSettings::notify_for`). And
/// the people it can be about, shared by every account: the person's own
/// list, not Gmail's, so it has no `account_id`. Both are outside the
/// settings' JSON, which a version that doesn't know them would drop them
/// from at its next save.
pub const MIGRATION_V55: &str = r#"
ALTER TABLE accounts ADD COLUMN notify_about TEXT NOT NULL DEFAULT 'inbox';
UPDATE accounts SET notify_about = 'allNew'
WHERE EXISTS (
  SELECT 1 FROM app_settings
  WHERE key = 'app'
    AND CASE WHEN json_valid(value) THEN json_extract(value, '$.notifyFor') END = 'allNew'
);
CREATE TABLE IF NOT EXISTS notify_people (
  email TEXT PRIMARY KEY COLLATE NOCASE,
  name TEXT,
  added_at INTEGER NOT NULL
);
"#;
