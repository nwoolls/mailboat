# The yearly security assessment (CASA)

How to get through Google's security assessment for Mailboat's own OAuth
client, written after the first one (2026-11 to 2026-12; it passed on
2026-12-09) so the next one doesn't start from scratch. It is about the
assessment, not about any one lab. Google's verification itself is in `docs/GOOGLE-VERIFICATION.md`; the
work behind each round is in `docs/ROADMAP.md`.

## What Google requires

- Mailboat asks for restricted Gmail permissions (`gmail.modify`,
  `gmail.settings.basic`), so Google requires an App Defense Alliance (ADA)
  CASA assessment at level AL1 (formerly Tier 2) from an ADA-authorized lab,
  then again every year. Google's email gives each round's due date, which
  is the deadline to plan from, and the Google Cloud project number.
- Having no server didn't make Mailboat exempt: the submission asked for an
  exemption, and Google required the assessment anyway (2026-11-15).
- AL1 is a self-assessment the lab reviews: written answers and evidence for
  each test case, plus scans the lab runs. The ADA keeps two specifications
  (github.com/appdefensealliance/ASA-WG): CASA, which Google asks for and
  which is written for web apps and APIs, and DASA, for desktop apps, which
  is only a guide to what a lab may ask of one. Google receives a CASA
  letter of validation.
- The lab sends the letter to Google. Then reply to Google's verification
  email.

## Before buying: what to ask the lab

The lab's answers decide what to build first, so ask before paying:

- how it assesses a desktop app with no server, and what it scans;
- whether `cargo deny` and `bun audit` count as the dependency scans;
- whether a local cache that relies on the computer's disk encryption is
  acceptable (since 0.4.0 the app encrypts its cache itself, so this matters
  less);
- what goes on the certificate for a solo developer (the first time: the
  owner's own name in place of a company);
- how many submissions the plan includes, and what counts as one.

Read the plan's terms against what the portal shows. The first time, the
plan's description and the portal counted retests differently; screenshots
of both are kept with the evidence.

## Preparing a few weeks ahead

Everything below goes in a dated folder of `~/casa-evidence/`, outside the
repository (see "What stays out of the repository"). Gather it from the
version the website serves, not from `main` or a beta.

- Our own scans, so the lab's start clean or with each finding explained:
  `scripts/semgrep.sh`, `scripts/fluid-attacks.sh <folder>` (needs Docker),
  gitleaks over every commit on every branch, and GitHub code scanning's
  open and dismissed alerts. Write down why each dismissed alert or
  suppressed finding is a false positive.
- Dependency scans at that version's tag: `cargo deny check`,
  `bun audit --prod` (what ships) and `bun audit`, and
  `osv-scanner scan --recursive .`. The full `bun audit` and osv-scanner
  include development tools that aren't in the app; say so in a short note
  uploaded with them.
- The SBOM attached to that release (one per download).
- The signing and binary checks for macOS and Windows (hardened runtime,
  notarization, Authenticode with `signtool verify /v /pa`, the Windows
  binary flags).
- An SSL Labs report for getmailboat.app, and the domain's full DNS export
  (subdomain takeover).
- Screenshots of two-step sign-in on the accounts that control the Google
  Cloud project, GitHub and the domain, cropped to show no phone number or
  address.
- A sync-log sample from adding the dedicated test Google account and its
  first sync. Demo mode can't produce one: its Google is made up and signs
  nobody in. Read it over before sending.
- A data-flow diagram, and a written answer for each test case, checked
  against that version's code and linking to its tag
  (`https://github.com/nwoolls/mailboat/tree/v<version>`). Most answers come
  from `docs/ARCHITECTURE.md`; the last round's answers in
  `~/casa-evidence/` are the starting point.

## Fitting a desktop app into a web-app process

The lab's portal and the CASA test cases are built for web apps. The first
time, the analyst asked for a Postman collection and the target API URLs.

- Say up front, in the portal and in writing: Mailboat has no backend
  server, API or web app of its own. For its Google features it calls
  Google's APIs directly from the user's computer with the user's own
  token, so there is no Postman collection, login URL or API to scan. Its
  other traffic (the update check on getmailboat.app, remote images in
  mail, the AI providers a user chooses) is listed in the privacy policy;
  check it against the version under review before writing this.
- The only web target is https://getmailboat.app, a static site. The
  analyst accepted it as the target, the scan was set to a public
  (unauthenticated) one, and the analyst said the reviewers would download
  the app from it.
- The first time, the portal had a free-text field for test conditions, and
  the explanation above went there, with where to download the app and the
  source link. Use whatever place the lab's portal offers, and the written
  reply too.
- The first time, the test cases a web scan covers were left to the lab's
  scan and the developer answered the rest. Ask the lab which cases it
  covers.

## Letting the reviewer sign in

- The reviewer needs Mailboat's own OAuth client file. Share it through a
  private link restricted to the reviewer's address that expires (the first
  time, a 1Password share link). Never put the file or its values in an
  email.
- The client of the project under Google's verification is in production,
  so the reviewer needs no test-user entry. The first time, Google hadn't
  approved the app yet, so these held, and the email said so: the reviewer
  signs in past the "unverified app" screen; an account with Advanced
  Protection on can't (Google blocks unverified apps for it), nor can one
  whose Workspace administrator blocks third-party apps; and at most 100
  accounts can ever grant the permissions over the project's lifetime.
  Check which still apply once Google has decided
  (`docs/GOOGLE-VERIFICATION.md`).
- Loading the file in the app: on the first setup step press "Change",
  choose "I already have my OAuth credentials", then "Choose file…".

## Versions during the review

The reviewer downloads whatever the website serves. If a new version ships
during the review, recheck every answer against it before resubmitting: the
first time, 0.4.0 shipped mid-review and changed the answers on encryption
and file handling. Update every code link to the new tag, and rerun the
dependency scans.

## Portal pitfalls

These were seen the first time and may differ with another lab or a later
portal:

- A "not applicable" answer counted only after its own confirm button was
  pressed; saving the page wasn't enough.
- A saved case could show read-only, and opening it for editing came back
  with its answers cleared. Keep a copy of every answer outside the portal.
- The notification emails came from an address that rejected replies. Write
  to the lab's own address, with the customer-success contact in copy.
- Each submission used one of a fixed number of attempts, and the lab's own
  scans didn't use one. When the lab reopened the assessment for edits, it
  gave the attempt back. Read the count in the submit dialog every time.
- The application's URL field said to leave it blank for a desktop app; the
  analyst later asked for the website as the target, and it went there.

## What stays out of the repository

The evidence, the scan reports, the written answers, the OAuth client file,
the certificate details (name, address, project number), the lab's emails
and the price all stay in `~/casa-evidence/` and the owner's password
manager. The repository is public, so this page says what to gather, never
what it contained.
