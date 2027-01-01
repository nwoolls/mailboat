<div align="center">

<img src="docs/images/icon.png" alt="" width="112" height="112">

# Mailboat

**All your Gmail accounts in one calm inbox.**

A fast, keyboard-first Gmail client for macOS, Windows and Linux. Free and open source.

▶ [Watch the trailer](https://getmailboat.app/video/trailer.mp4) (77 seconds, with music)

[![CI](https://github.com/nwoolls/mailboat/actions/workflows/ci.yml/badge.svg)](https://github.com/nwoolls/mailboat/actions/workflows/ci.yml)
[![OpenSSF Scorecard](https://api.scorecard.dev/projects/github.com/nwoolls/mailboat/badge)](https://scorecard.dev/viewer/?uri=github.com/nwoolls/mailboat)
[![OpenSSF Best Practices](https://www.bestpractices.dev/projects/16828/badge)](https://www.bestpractices.dev/projects/16828)
[![License: GPL-3.0](https://img.shields.io/badge/license-GPL--3.0-blue)](LICENSE)
![Platforms: macOS, Windows and Linux](https://img.shields.io/badge/platforms-macOS%20%7C%20Windows%20%7C%20Linux-blue)
![Built with Tauri, Rust and React](https://img.shields.io/badge/built%20with-Tauri%20%C2%B7%20Rust%20%C2%B7%20React-orange)

[Website](https://getmailboat.app) · [Get started](#get-started) · [Features](#why-mailboat) · [Privacy](#your-mail-stays-yours) · [Build from source](#build-from-source) · [Roadmap](docs/ROADMAP.md) · [Architecture](docs/ARCHITECTURE.md)

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="docs/images/hero-dark.png">
  <img src="docs/images/hero-light.png" alt="Mailboat showing a unified inbox of two Gmail accounts, with a conversation open" width="860">
</picture>

</div>

> Version 0.6.0 is out, with signed downloads for Mac (Intel and Apple silicon) and
> Windows on the [releases page](https://github.com/nwoolls/mailboat/releases/latest),
> and it offers updates that you install when you choose. You use your own
> Google Cloud project, and the app walks you through it (about ten minutes, once).

## Why Mailboat

Mailboat talks to Gmail's API directly and keeps a local cache, so browsing and
search are instant. Its calm, minimal look is inspired in part by Notion Mail,
which has since shut down.

- **One inbox for every account.** Personal, work and school Gmail accounts side
  by side, each with its own color. Threads never merge across accounts, and
  every action uses the account the mail belongs to.
- **Keyboard first.** Gmail's own keys (`j`/`k`, `e`, `#`, `g` then `i`, `c`,
  `r`…), and a command palette on <kbd>⌘K</kbd> for everything else.
- **Instant search.** Local full-text search across all accounts, with Gmail's
  own search (`from:`, `has:attachment`…) merged in as it arrives.
  Keep a search in the sidebar as a saved search, a folder that updates itself.
- **Read mail safely.** Email is cleaned in Rust and shown in a sandboxed view
  with no scripts. Known tracking pixels, and known tracking codes in
  links, are removed, and dark mode recolors email instead of inverting it.
- **Sign-in codes and meeting invitations.** One-time codes surface as a pill
  on the row; invitations get Yes, Maybe and No right in the email, answered through Google Calendar.
- **Rules, signatures and vacation reply.** Edit your Gmail filters,
  signatures and vacation reply in the app.
- **Your own domain's address.** Send from it through its own mail server,
  and Gmail still keeps the copy in Sent, now that Gmail is ending "Send mail
  as" for other providers.
- **What still needs an answer.** To Reply lists recent questions you
  haven't answered, and Waiting the ones you asked and got no answer to.
- **Unsubscribe from mailing lists.** Leave one from its email, or from a list
  of the ones that write to you.
- **Tasks and events from an email.** Add a Todoist task or a Google Calendar
  event. AI can fill in the form.
- **Emoji reactions.** They show on the email they answer, as in Gmail, and you
  can send your own.
- **Import from Apple Mail.** Bring old mail into Gmail, with its folders as
  labels.
- **Warnings about suspicious mail.** One shows when a sender's domain imitates
  one you know, or a link shows one web address and goes to another.
- **Undo send.** Five seconds to take it back by default, up to thirty.
- **Templates.** Start an email from one you saved, or put one into what
  you're writing, with fields you fill in each time: a date in the format you
  choose, a list of changes, a first name. Save one from what you're writing
  or from an email you sent. Kept on your computer.
- **AI that stays optional.** Summaries, a writing assistant, reply ideas and
  translation, through Apple Intelligence on your Mac or your own Claude or
  ChatGPT subscription. No API keys, and nothing is sent without you seeing it.
- **Works with your AI apps.** Let Claude Desktop or Claude Code search and read
  your mail, save drafts, and label and archive, over MCP. Each is off until you turn it on, and AI apps can never send.
- **Toys for Inbox Zero.** An empty view can have a toy (a glow that follows the pointer,
  a pond, bubble wrap to pop, or a sky that follows the time of day) or one of eleven
  screensavers, drawn in pixel art or ASCII art.

### A closer look

<table>
  <tr>
    <td width="50%" valign="top">
      <picture>
        <source media="(prefers-color-scheme: dark)" srcset="docs/images/features/rules-dark.png">
        <img src="docs/images/features/rules-light.png" alt="The rule editor over the list of Gmail rules">
      </picture>
      <br><sub><b>Gmail rules</b>, edited in the app. Google runs them, even when Mailboat is closed.</sub>
    </td>
    <td width="50%" valign="top">
      <picture>
        <source media="(prefers-color-scheme: dark)" srcset="docs/images/features/write-with-ai-dark.png">
        <img src="docs/images/features/write-with-ai-light.png" alt="The writing assistant drafting a reply from a reply idea">
      </picture>
      <br><sub><b>Write with AI</b>: reply ideas and drafts from Apple Intelligence, on your Mac.</sub>
    </td>
  </tr>
  <tr>
    <td width="50%" valign="top">
      <picture>
        <source media="(prefers-color-scheme: dark)" srcset="docs/images/features/ai-apps-dark.png">
        <img src="docs/images/features/ai-apps-light.png" alt="Settings for AI apps, with one-click buttons to connect Claude Code and Claude Desktop">
      </picture>
      <br><sub><b>AI apps</b>: let Claude search your mail, save drafts, label and archive while Mailboat is open. Off by default; it can never send.</sub>
    </td>
    <td width="50%" valign="top">
      <picture>
        <source media="(prefers-color-scheme: dark)" srcset="docs/images/features/screensaver-ascii-dark.png">
        <img src="docs/images/features/screensaver-ascii-light.png" alt="Jellyfish drawn in ASCII characters drifting over an empty view">
      </picture>
      <br><sub><b>Inbox Zero</b> has toys: a glow, a pond, bubble wrap, a sky, and eleven screensavers, in pixel art or ASCII art.</sub>
    </td>
  </tr>
  <tr>
    <td width="50%" valign="top">
      <picture>
        <source media="(prefers-color-scheme: dark)" srcset="docs/images/features/codes-dark.png">
        <img src="docs/images/features/codes-light.png" alt="A sign-in code email, with the code as a pill on its row and in a panel with a Copy button">
      </picture>
      <br><sub><b>Sign-in codes</b> become a pill on the row: click it to copy.</sub>
    </td>
    <td width="50%" valign="top">
      <picture>
        <source media="(prefers-color-scheme: dark)" srcset="docs/images/features/privacy-dark.png">
        <img src="docs/images/features/privacy-light.png" alt="Settings, Privacy: each thing that leaves the computer, what is sent and when, with a button to the setting that decides it">
      </picture>
      <br><sub><b>Privacy</b>: everything that leaves your computer, on one page, with the setting behind each.</sub>
    </td>
  </tr>
</table>

More pictures of more features, in [docs/FEATURES.md](docs/FEATURES.md).

## Your mail stays yours

- **No servers of ours.** Mailboat talks to Google from your computer. There is
  no Mailboat account, no tracking and no analytics.
- **Update checks.** Mailboat looks for a new version when it
  starts and about once a day (Settings → General turns this off). A look fetches
  one file from getmailboat.app, which passes it on to GitHub, so both see your
  IP address; the version you run and your kind of computer aren't sent. When
  you install an update, GitHub also learns your kind of computer. Nothing is
  installed without your click, and an update must carry the project's
  signature, made for the version it announces, or it is refused.
- **Tokens in the keychain.** Sign-ins live in the macOS Keychain, Windows
  Credential Manager or your Linux desktop's keyring, and so do the passwords
  of mail servers you add. Never in a file, never in the database.
- **An encrypted cache.** The mail database and the attachments and images
  Mailboat keeps are encrypted, with a key kept in the keychain. An
  attachment you open in another app gets an unencrypted copy, deleted when
  Mailboat quits or starts again once no other app has it open. What you save
  to Downloads isn't encrypted.
- **Mail goes to an AI only when you chose that provider.** Apple Intelligence
  runs on your Mac. Claude and ChatGPT are used through their own command-line
  tools, signed in as you. Claude runs with no tools at all; ChatGPT's tool
  can't promise that, so it is fenced in (every setting turned off, a sandbox
  on the Mac and on Linux with bubblewrap, and a check that stops it if
  anything unreviewed stays on; see
  [docs/ARCHITECTURE.md](docs/ARCHITECTURE.md)). Prompts and answers are never
  logged. Summaries you ask for are kept in your local cache so they aren't
  generated twice.
- **Remote images are your call.** They load by default (Settings → Viewing can
  limit this to people you've written to, or block them), never in Spam, and
  new mail's images are fetched as it arrives, so opening an email normally
  makes no request (an image that couldn't be fetched, or was evicted from the
  cache, loads when you open the mail, as the setting allows).
- **Open source.** Read every line. The code has been through several rounds
  of review by AI code-review agents (findings and fixes are in the
  [roadmap](docs/ROADMAP.md)). There has been no third-party security audit.

## How it compares

| | Mailboat | Gmail on the web | Mimestream |
|---|---|---|---|
| Price | Free, open source (GPL-3.0) | Free | Paid subscription |
| Platforms | macOS, Windows, Linux | Any browser | macOS (iOS and iPadOS in beta) |
| Several accounts in one inbox | Yes, unified | Switch between accounts | Yes |
| Local cache and search | Yes | Only with Chrome's optional offline mode | Yes |
| AI summaries of conversations | Yes: Apple Intelligence on your Mac, or your own Claude or ChatGPT | Google's Gemini features, where offered | Not documented |
| Write, rewrite and reply with AI | Yes: drafts, rewrites, reply ideas and translation, shown in the editor before anything is sent | Google's Gemini features, where offered | In the compose window, through Apple's Writing Tools (and ChatGPT through Apple, on macOS 15.2+) |
| Sign-in codes surfaced on the row | Yes, with a Copy button | No | Not documented |
| Meeting invitations answered in the email | Yes | Yes | Yes |
| Lets AI apps (Claude, others) use your mail | Yes, over MCP, off by default | No | Not documented |
| Source code | Public | Closed | Closed |
| Setup | Your own Google Cloud project, once | None | Sign in with Google |
| Maturity | Early development | Mature | Mature |

*Mimestream's column comes from its website and release notes, checked on
2026-11-01. "Not documented" means I found nothing there, not that it can't
be done. Check each product's site for today's details.*

## Get started

1. **Download it** from the
   [releases page](https://github.com/nwoolls/mailboat/releases/latest): the
   `universal.dmg` for a Mac (Intel or Apple silicon; Intel Macs are supported
   until Apple stops their security updates), or the `x64-setup.exe` (most PCs) or
   `arm64-setup.exe` (Windows on Arm) for Windows, or for Linux a `.deb`, an
   `.rpm` or an AppImage (`amd64` or `x86_64` for most PCs, `arm64` or
   `aarch64` for Arm). You can also install it with Homebrew on a Mac
   (`brew install nwoolls/tap/mailboat`) or with winget on Windows
   (`winget install nwoolls.Mailboat`). macOS asks once whether you
   want to open an app from the internet, as it does for any app that isn't from
   the App Store. Rather build it yourself? See
   [Build from source](#build-from-source).
2. **Create your own Google Cloud project**, once. The app walks you through it:
   one card per step, each with a button that opens the right Google page, then
   you drop the downloaded file on the window. The short version, and the full
   guide, are in [docs/GOOGLE-SETUP.md](docs/GOOGLE-SETUP.md).
3. **Sign in** with each Gmail account. Google warns that the app isn't
   verified: press **Continue**, it's your own private project. The first sync
   takes a while, because Gmail limits how fast an account can be read; the
   inbox fills in first.
4. **Optional:** turn on AI in Settings → AI ([docs/AI.md](docs/AI.md)).

Want to look around first? [Demo mode](docs/DEVELOPMENT.md#demo-mode) opens the
app full of made-up mail, with no Google connection.

## Keyboard shortcuts

| Keys | Action |
|---|---|
| `j` / `k` | Next / previous conversation |
| `↩` or `o` | Preview the selected conversation |
| `/` | Search |
| <kbd>⌘K</kbd> | Command palette |
| `g` then `i` / `u` / `s` / `t` / `d` / `a` / `e` | Go to Inbox / Unread / Starred / Sent / Drafts / All Mail / Archive |
| `e` | Archive |
| `#` | Move to Trash |
| `u` · `s` · `l` · `v` | Read/unread · star · labels · move to |
| `=` · `-` | Important · not important |
| <kbd>⇧</kbd>`T` | Create a task (with Todoist connected) |
| <kbd>⌘F</kbd> | Find in the open conversation |
| `x` and <kbd>⇧</kbd><kbd>↓</kbd> | Pick one or a range |
| `z` or <kbd>⌘Z</kbd> | Undo |
| `c` · `r` · `a` · `f` | New message · reply · reply all · forward |
| <kbd>⌘↩</kbd> · <kbd>⇧⌘↩</kbd> | Send · send and archive |
| `?` | Every shortcut |

On Windows and Linux, <kbd>Ctrl</kbd> takes the place of <kbd>⌘</kbd>.

## How it's built

Rust owns sync, storage, sign-in, sending and search; the React interface only
draws what Rust tells it. One query layer serves every list, so the unified
inbox is a query, not a copy.

```mermaid
flowchart LR
  UI["React UI"] -->|"typed commands"| CMD["Tauri commands"]
  CMD --> CORE["mail-core (Rust)"]
  CORE --> DB[("SQLite + FTS5")]
  CORE --> KC["OS keychain"]
  CORE -->|"paced HTTPS"| G["Gmail REST API"]
  CORE -->|"events"| UI
```

[Tauri](https://tauri.app) v2, Rust, SQLite with FTS5, React, TypeScript and
Tailwind, with [Bun](https://bun.sh) for tooling. The details, and a dated
table of why each choice was made, are in
[docs/ARCHITECTURE.md](docs/ARCHITECTURE.md).

## Build from source

You need macOS with the Xcode command line tools (the Swift compiler builds the
Apple Intelligence helper), [Rust](https://rustup.rs) (stable) and
[Bun](https://bun.sh).

```sh
bun install
bun tauri dev
```

Windows is built from a Mac for now, and checked on Windows by CI. Checks, the
test suite, demo mode and the rest are in
[docs/DEVELOPMENT.md](docs/DEVELOPMENT.md).

## FAQ

**Why do I need my own Google Cloud project?**
Google asks apps that read Gmail to pass a yearly paid security assessment.
Mailboat has no server that touches your mail, so the assessment would only
exist to tick a box. Using your own project means there is no review, no
user limit and nobody in the middle. A paid, no-setup version may come later
([docs/RELEASE.md](docs/RELEASE.md)); the open-source one stays.

**Google signs me out every seven days.**
While a project is in Google's "Testing" mode, which is how you
set yours up, Google ends each sign-in after seven days. Signing in
again takes one click.

**Is it safe?**
The code is public. It passed the security assessment Google requires of
Gmail apps (CASA at level AL1: answers, evidence and scans, reviewed by an
authorized lab) in December 2026, and AI code-review agents have reviewed it
several times. Mail is sanitized and sandboxed,
tokens stay in your keychain, and the AI features are fenced. See
[Your mail stays yours](#your-mail-stays-yours) and
[SECURITY.md](SECURITY.md).

**Windows? Linux?**
Both. The releases page has a signed Windows installer for x64 and one for
Arm, and for Linux a `.deb`, an `.rpm` and an AppImage, each for x86-64 and
Arm. All of them update themselves.

**What's next?**
Version 0.7.0 brought unsubscribing from mailing lists, lists of the mail that still needs
an answer, tasks and events from an email, emoji reactions, warnings about
suspicious mail, contact photos, and an import from Apple Mail.
What may come next is in the [roadmap](docs/ROADMAP.md).

## Contributing and license

Bug reports and ideas are welcome as issues, and questions go in
[Discussions](https://github.com/nwoolls/mailboat/discussions). Code from outside isn't accepted;
[CONTRIBUTING.md](CONTRIBUTING.md) explains why. Security problems:
[SECURITY.md](SECURITY.md).

Copyright © 2026 Nate Woolls. Mailboat is free software under the
[GNU GPL v3](LICENSE). Commit hashes
mentioned in the older docs come from the private repository this one was
cleaned from, so they won't be found here.
