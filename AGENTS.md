# Mailboat — agent instructions

Mailboat is a cross-platform desktop Gmail client (macOS, Windows and
Linux). It uses the Gmail REST API directly, with a calm, minimal look
(MonoCode × Notion Mail).

Agents write all the code, so:

- Make work checkable: tests, type checks and the linter must pass, and you
  report their real output. Never claim something works without running it.
- Before each commit, run `bun run check:quick` (seconds to about a minute)
  and the tests for what changed, browser tests included. Never commit code
  without them passing.
- Before each push, run the tests for all the code the branch changed, once,
  on the tree that will be pushed: review fixes in and `origin/main` merged.
  Never push code without them passing. Run a test only if the code under it
  changed (owner, 2026-12-29; the full check used to run before every
  commit):

  | The branch changed | Run before the push |
  |---|---|
  | Only docs (`docs/`, `README.md`, this file, changesets), or only comments or a printed message in a script | `bun run check:privacy` (seconds; docs are where real mail details leak most easily), and `bun run fmt:check` |
  | Only the website | `bun run check:web` |
  | Only scripts or tooling | `bun run check:web`, and run the script itself |
  | Only Rust, with `bindings.ts` unchanged | `bun run check:rust`, then `bun run check:web` (the browser tests fake the Rust side) |
  | Anything in `src/`, `tests/browser/` or `demo/`, or the web dependencies or build | The full `bun run check` |

  In doubt, run the full check. If something changes after it passes, run
  only what that change calls for. CI runs its own checks on every pull
  request.
- Explain decisions in plain language. Never leave the owner to debug by hand.

## Real mail never goes in the repository

Mailboat is an email app, and whoever reports a bug or asks for a change
(the owner, a tester, a user) will naturally give examples from their own
mail. **None of it may be written down in the repository.** Not in code,
comments, tests, fixtures, docs, the roadmap's bug notes, commit messages,
pull request or issue text, screenshots, or logs. Once pushed, it is public
for good, and history rewrites are costly and never complete.

What counts as real mail:

- Who: senders, recipients, people's names, email addresses, usernames,
  phone numbers, companies, banks, employers, schools, or services named as
  the source of an email ("an email from <real company>").
- What: subjects, message text, snippets, labels or folders from a real
  account, attachment names, order, ticket or account numbers, links.
- Numbers measured on a real mailbox or cache: how many messages, how many
  matched, how many codes were found, a share ("2% of emails"), timings <!-- privacy-ok: an example of what not to write -->
  taken on real data, sizes, dates or times of real messages, sign-in times.
- Screenshots or descriptions of the app showing real mail or a real
  desktop. Only demo mode (`bun run demo`, made-up mail) may be pictured.

What to do instead:

- Describe the behavior in general terms: "a newsletter that declares
  light-only but forces a white page", "a bank notice with a white box set
  inline", "a mailing list with a long recipient line". Keep what is needed
  to reproduce it, never who sent it.
- Reproduce with made-up data: people from demo mode (Maya Chen, Priya Raman,
  Jordan Park), addresses on reserved domains (`@x.example`, `example.com`),
  invented subjects, companies and numbers (phone numbers `555-01xx`).
- Made-up amounts in test data (a fake invoice total, a fake price in a
  sample email) are fine; amounts for the project's own price, fees or
  income are not written down at all.
- Qualitative wording for real-world measurements ("most", "a small share",
  "thousands of"). Numbers that are design parameters or documented limits
  (quotas, batch sizes, sync scope) are fine.
- Investigating with the owner's real mail is allowed **locally**; record the
  conclusion, never the data. A throwaway script that reads the real cache
  prints aggregates to the terminal only and is never committed with its
  output, a path to the real database, or real examples in its comments.
- If the owner pastes or attaches real mail (a screenshot, an example),
  treat it as input to read, not content to keep: do not copy it, quote it,
  or paraphrase identifying details into any file or message. Reply in
  general terms too.

How this is enforced:

- `bun run check` (and `check:quick`) run `check:privacy`
  (`scripts/check-privacy.ts`): it fails on an address at a real domain, a
  real-looking phone number, wording that reports a measurement on a real
  mailbox, and any term in the owner's local denylist
  (`~/.config/mailboat/privacy-denylist`, one term per line, never committed:
  real names, companies and domains seen in their own mail). It cannot know
  every name, so reread your diff and commit message for real details before
  committing. A rare false positive may carry the marker `privacy-ok` on
  its line, with a reason.
- Reviews (Copilot, pull requests, the owner) check for it too.
- If real mail slips in anyway: stop, tell the owner, and do not paper over
  it with a follow-up commit; removing it from history needs a rewrite.

## Docs to keep current

- `docs/ROADMAP.md`: every item of a release (or a milestone), ticked when
  done. Update it in the same commit as the work. Since 2026-11-14, work is
  planned by release: a section per release (`## 0.3.0`) holds the items
  pulled into it from "Later / unscheduled", and a milestone is kept only
  for a project that spans releases and waits on something of its own
  (Milestone 18, the paid option, which the owner decides on now that Google
  approved the verification). If something moves between releases,
  milestones or the backlog, move it there with a note; nothing may
  silently drop off. Items under "Decided not to fix" and "Considered, not
  planned" in "Later / unscheduled" are settled: never pull one into a
  release or a sweep unless the owner reopens it. Before pulling any other
  item in, or starting on one, check `docs/ARCHITECTURE.md`'s decisions
  table for a decision it would undo, and ask the owner first if there is
  one (owner, 2026-12-20).
- `docs/ARCHITECTURE.md`: how the app works, plus a dated decisions table.
  Add a row when you make a choice a future agent might second-guess
  (a library, a limit, a security trade-off).
- `docs/RELEASE.md`: the release plans (closed and paid, open source,
  hybrid) and the research behind them. The owner chose the hybrid
  (2026-10-25); its work is tracked in the roadmap, Milestones 10–18.
- Release docs: while a release is being built, the website, the policy,
  `docs/FEATURES.md`, pictures, loops and trailers for its features wait in
  one draft pull request of their own, merged after the release
  (`docs/DEVELOPMENT.md` → Releasing → Release docs; owner, 2026-11-29). A
  feature's pull request doesn't touch them; it adds what they need to the
  release's "Release docs" item in the roadmap. The rules below for the
  website and the policy apply to that pull request, and "in the same
  commit" below means that pull request for an unreleased feature. Three
  exceptions stay with the code, since a check ties them to it: a change to
  `SCOPES`, to a default the policy states or to behavior it states
  (`BEHAVIORS`) updates the policy in the feature's own pull request, the
  version notice and chip change in the release's version pull request
  (that section says how), and so does the version's What's new page
  (`website/whats-new/<version>/`), since the app shows it before the
  release docs merge. The release session (each beta and the stable)
  curates the notes, checks that everything the page mentions (smaller
  changes too) can be shown in demo mode and makes it showable in the same
  pull request where it can't (owner, 2026-12-22), takes screenshots and
  loops where a picture helps, adds them to `gallery.sh`, and puts them on
  that page; the release docs pull request then reuses them
  (`docs/DEVELOPMENT.md` → Releasing → What's new pages; owner, 2026-12-21).
- Demo mode: a new feature that the demo can show goes into the demo in the
  feature's own pull request (made-up mail in `demo/mail.json`, or a
  demo-only path in the code), with a test that the demo has it and, when it
  isn't in plain sight, a line in `docs/DEVELOPMENT.md` → Demo mode. If the
  demo can't show it, say why in its roadmap item (owner, 2026-12-29).
- `website/`: the public site. Its feature cards and `website/privacy.html`
  must match what the app does, because Google's verification reads the
  policy against the app. A change to what leaves the device, the Google
  permissions asked for (`SCOPES`), what is stored or deleted, or a default
  in Settings updates the policy in the same commit, and a new or changed
  feature updates its card. Say only what the code does (check it); when the
  app is more private than the policy claims, fix the policy too.
  `bun run check:website` backs this for three things (`scripts/policy.ts`):
  it fails when a permission in `SCOPES` has no line in the policy's list (or
  the list has one `SCOPES` doesn't ask for), when a default the policy states
  no longer matches the code (`crates/core/src/settings.rs`, and the update
  schedule in `src-tauri/src/updates.rs`), and when the code behind a
  behavior the policy states changes (`BEHAVIORS`: Spam and Trash images,
  tracking pixels, the keychain, AI apps, removing an account, update checks).
  A new permission needs a line in `SCOPE_LABELS`; a new stated default needs
  an entry in `CLAIMS`, and a new stated behavior one in `BEHAVIORS` (the
  files they name are read through `POLICY_SOURCES`). When a pinned function
  changes, reread its policy sentence: if it still holds, update its `exact`
  text; if not, change the policy. The pins are best-effort guardrails
  (owner, 2026-11-30), not proof.
- Settings → Privacy (`src/features/settings/model/privacy.ts`, with its
  test): the page in the app that lists everything that leaves the computer
  and the setting behind each part, read from the real settings, and says what
  stays on the computer. A change to what leaves the device, to a setting that
  decides it (a new setting, a changed default or choice), or to what is kept
  or for how long, updates this page in the feature's own commit (the policy
  and the cards follow in the release docs pull request, or in the same
  commit for the exceptions above), and says only what the code does. A test in
  `crates/core/src/settings.rs` backs it: every setting must be listed as on
  the page or as not about privacy, so a new setting fails until someone
  decides which, and the page's wording for each row has tests of its own.
  Each text (a row's description, or the line with its current choice) is one
  or two short sentences in general words, which a test caps: to update a
  row, reword or generalize it, never add a sentence, and put the details
  in the comment above the row in `privacy.ts`. A row that is still
  true needs no change (owner, 2026-12-26).
- The help text on every other Settings page follows the same rule (owner,
  2026-12-27): at most two short sentences, and none where the label and the
  control already say it. Leave out how it works, what happens in rare cases
  and what a switch in plain sight does. When a feature changes, reword the
  text, never add a sentence. `src/features/settings/model/settingsText.test.ts`
  caps it, reading every row, group and paragraph from the source; text built
  in a helper is listed there by hand, so add a new helper's. Don't raise its
  limits, and turn down review findings that only ask for more detail.
- `README.md`: what it is and why, for people. Setup and running live in
  `docs/DEVELOPMENT.md`, Google credentials in `docs/GOOGLE-SETUP.md`, AI in
  `docs/AI.md`.

### Writing for people

Anything a person will read goes through the `unslop` skill before it is
committed: `README.md`, everything in `docs/`, `CONTRIBUTING.md`,
`SECURITY.md`, the other READMEs, the issue and pull request templates,
and the website's text (`website/`: every page's visible copy, its
`<title>` and description, and image `alt` text), and the text the app
shows: labels, buttons, tooltips, messages, errors, notifications,
onboarding, the demo's mail, and the instructions that ask a model to write
for the user.
Run it on the whole file when you write a new one or change one a lot, on
the changed passages when you touch a long log (`docs/ROADMAP.md`,
`docs/ARCHITECTURE.md`, `docs/RELEASE.md`), and on the strings you add or
change in the app. It repairs only what is clearly wrong, so read the diff
afterwards: no fact, number, link, quoted string, "never" or "must", or
recorded decision may change. Files written for agents (`AGENTS.md`,
`CLAUDE.md`, `.github/copilot-instructions.md`) are exempt from the pass,
not from the spelling rule below. A docs-only commit still needs
`bun run check:privacy`.

Before the `unslop` pass, run the `declauding` skill on the same text, and
also on commit messages and pull request descriptions. Write the draft first
without it loaded, then run it: it turns model-shaped sentences (staged
reveals, verdict headers, aphoristic closers, flat-certainty words) into plain
statements and checks with its diff script that no claim was lost or
invented. When you wrote the draft, its structural review step runs in a
subagent, since the writer can't judge its own prose. Its rules give way to
facts: no claim, number, link, pinned sentence (`CLAIMS`) or "never" or "must"
may change in a declauding edit.

Spell in American English everywhere a person reads it (all of the above):
color, behavior, organize, summarize, center, gray, license, canceled,
toward. Write it that way from the start, and fix it in the `unslop` pass.
Leave as they are an identifier or an API value (`CoreError::Cancelled`,
Google's `"cancelled"` calendar status), a CSS keyword, a quoted name such
as a required status check (`cargo-deny (licences, advisories)`), and
the older sections of `CHANGELOG.md`. Code comments and variable names are
not part of this rule.

## Conventions

Rust:
- Errors are `mail_core::CoreError`; commands convert them to `AppError`
  (`kind` + `message`). No `unwrap()` outside tests except on mutex locks.
- Never hold the database lock (`db.conn()`) across an `.await`, and never
  take it inside a `for`, `match` or `if let` header: bind the result to a
  variable first. A temporary in a `for` header deadlocked app startup, and
  one in a `match` header loading older mail; clippy
  (`significant_drop_in_scrutinee`) now fails on these.
- Logic and its tests live in `crates/core`. Unit tests in `#[cfg(test)]`
  modules; Gmail behavior tests in `crates/core/tests/` against fixtures.
- Diagnostics go to the sync log. Never log email content or tokens.
- Prefer a maintained crate for security-sensitive or standard protocols;
  record the choice (or why not) in the ARCHITECTURE decisions table.

TypeScript:
- Feature code in `src/features/<name>/model` (pure logic, Vitest tests next
  to it) and `src/features/<name>/ui` (thin components).
- Data comes through TanStack Query hooks in `src/shared/lib/queries.ts`;
  call commands as `unwrap(commands.x(...))`.
- Derive state during render instead of setting state in effects (the
  linter enforces this).

Remotion (`video/`, the trailers): load the `remotion-best-practices` skill before working there; it routes to the others. The skills are installed per machine, not in the repository. Before rendering a new or changed trailer, show the owner a mockup of each card (a still with its caption and wording) and get each approved (`video/TRAILERS.md` → Mockups before rendering; owner, 2026-12-15).

Brand: the app's name lives in `brand.json` (plus Tauri's config files, the docs, the website's pages and the artwork), so a rename is one file. Rust takes it from
`mail_core::brand` (`NAME`, `SHORT_NAME`, `ID`, `ENV_PREFIX`;
`env!("BRAND_NAME")` inside `concat!` for constants), the UI from
`APP_NAME` (`src/shared/lib/brand.ts`), and comments say "the app".
Every other name is neutral. `bun run check:brand` (part of every check)
fails otherwise.

Commits: one topic each, imperative subject, a body that explains why.
- Make small, focused commits with clear messages.

Versions: the app's version is written once, in `package.json` (Rust reads
it as `mail_core::brand::VERSION`, `tauri.conf.json` points at it), and
only a release changes it, through Changesets. Every pull request adds a
changeset in `.changeset/` (`bun run changeset`, or by hand: see
`.changeset/README.md`): `patch`, `minor` or `major`, and one plain
sentence for people (no real mail details). Decide it by what the change
does to the app, not by what the pull request is about. A change to what
the app outputs or does gets a real changeset, even an invisible one (a
security cleanup, a stricter check on input): a `patch` for a fix, as the
image-address fix was, and a `minor` or `major` when it adds or breaks
something, as `.changeset/README.md` says. An empty one
(`bun run changeset --empty`) is for a pull request that changes nothing
the app outputs or does: docs, tests, tooling, or the website's text. A fix
to a problem that came in after the latest release (beta or stable) takes an
empty one too, since nobody using a release has seen it: before writing a
fix's changeset, check whether the latest `v*` tag has the problem, and say
in its roadmap entry when it came in (owner, 2026-12-30). A
change that only affects demo mode (`--demo`) takes an empty one too, though
the demo's code ships in the app: it's tooling for pictures and videos, and
nobody using the app needs it in the release notes (owner, 2026-11-20). When
a pull request mixes the two, the real changeset wins. Recheck it whenever
a commit is added to an open pull request. CI fails a pull request without
one, except Dependabot's and the release pull request (branch
`changeset-release/…`, which consumes them). Never edit the version or
older sections of `CHANGELOG.md` by hand, except for the test releases
0.0.1 and 0.0.2 (decided 2026-11-05), which have no generated bump. The
section `version-packages` writes is curated on the release branch into
notes for people (grouped, merged, and with every fix checked against the
release before, so a problem no release had is left out). A stable
release's notes are for someone who never used a beta: one entry for a
feature that several betas built up, and no fix to a problem that only betas
had (owner, 2026-12-30). See
`docs/DEVELOPMENT.md` → Releasing → Curating the release notes.

### Releases

`docs/DEVELOPMENT.md` → Releasing is the runbook, for a beta (a test version
on the Beta update channel) and for a stable release. For agents: the owner
decides when to release and publishes the draft; an agent prepares the
`changeset-release/…` branch, pushes the version tag when the owner says to
(signing starts then, with no approval step), and says what is left. If
`.changeset/pre.json` has `"mode": "pre"`, the repository is in beta mode and
`bun run version-packages` makes the next beta (only when a changeset added
since the last one asks for a release; read the version it wrote, and tag
that); `"mode": "exit"` means `pre exit` was run but `version-packages` has
not yet, so never commit one without the other. Never enter or exit beta mode
without the owner saying so. Versions and new `CHANGELOG.md` sections are
made only by `bun run version-packages`, never by hand; the new section is
then curated as `docs/DEVELOPMENT.md` → Releasing says (the exception for 0.0.1 and 0.0.2
under "Versions" is history, not a method).

After a stable release is published, its new version still has to be
submitted to winget by hand (`docs/DEVELOPMENT.md` → Releasing → winget). When
the owner says a stable release is published, or an agent sees it is, offer
to run that `komac update`. It opens a pull request on Microsoft's
repository under the owner's account, so it waits for their OK. Then check
that the Homebrew tap picked the version up.

### Pull requests (once the repository's ruleset is on)

Nothing goes to `main` directly. For each piece of work:

1. Branch from an up-to-date `main` (`git switch -c <topic>`), commit there
   (the checks and commit rules above still apply), and push the branch.
   Before every push (the first one too), bring the branch up to date:
   `git fetch origin`, then `git merge origin/main`, resolve any conflict,
   and then run the checks for a push (see the top of this file). Merge, don't
   rebase: a rebased branch needs a force push, which is never allowed.
   Other sessions merge work all day, and a branch is often hours old by
   the time its reviews are done, so a branch pushed without this tends to
   open as a pull request that already conflicts (owner, 2026-12-11). The
   shared logs conflict most: `docs/ROADMAP.md` (items ticked in the same
   section) and the end of the decisions table in `docs/ARCHITECTURE.md`
   (rows appended last). Keep both sides: every row and note from each,
   rows in date order.
2. Open a pull request with `gh pr create`: what changed and why, and the
   roadmap item it ticks. One topic per pull request. Then check that
   GitHub sees no conflict (`gh pr view --json mergeable` says
   `MERGEABLE`; `UNKNOWN` means it's still working it out, so ask again).
   Right after a push it can still answer for the commit before, so
   believe it only once `gh pr view --json headRefOid` names the commit
   you pushed. If it says `CONFLICTING`, merge `origin/main` again as
   above and push.
3. Wait for the checks (`gh pr checks`) and for Copilot's review. Deal with
   every review comment: fix it, or reply with why not. A failing check is
   never "flaky" until the logs show it.
4. The owner merges (squash, branch deleted), or says to. Then update the
   local `main`.

Before the first push of a branch, before opening its pull request, and
before each push that updates an open pull request, hand the owner an
independent review prompt (unless you run the reviewers yourself, or you
recommended no review and the owner agreed; both are below), made from
`docs/REVIEW-PROMPT.md` and filled in for the branch (what it does, the
decisions already made, what to look for), as one code block. Then wait: the
owner has it reviewed and brings the reviews back. Check each finding against
the code before acting on it: fix it, reject it with evidence, or ask the
owner; a finding is not true because a reviewer said so. Always hand over
the whole prompt, filled in, as one block the owner can copy as it is, in
every round (owner, 2026-11-26). For a later round, add a "What changed
since the last round" section inside it, so the fixes are verified first;
never hand over that section, or any other part, on its own.

When the `codex` and `grok` command-line tools are installed, run the
reviewers yourself instead of handing the prompt over (owner, 2026-12-30),
following `docs/REVIEW-PROMPT.md` → Running the reviewers yourself. A
branch's first review round needs no OK, with one reviewer or two (owner,
2027-01-01): choose them by the rules there and tell the owner how many
you're running, which models and why. Ask before a retry or a later round,
naming the same, and before skipping the review. Use Codex at high effort
only when the change needs it (owner, 2026-12-31).

How many reviews (owner, 2026-11-26):

- Two independent reviewers is the baseline for the first round. When you
  run the reviewers or hand over the prompt, give the number with a one-line
  reason: two by default; one, or none, when the risk is low. A branch that
  only changes docs may need one. A fix for a flaky test may need none: when
  its diff touches only tests (and the test's entry under Flaky tests), and
  the full `bun run check` and the repeated runs from `docs/DEVELOPMENT.md` →
  "A browser test that fails now and then" pass, tell the owner a push and
  pull request are safe without review, and why; pushing still waits for
  their OK. Any app code in the fix gets the normal review.
- After each round, once its findings are dealt with, tell the owner
  whether another round is worth it and with how many reviewers (one or
  two), and why. Perfect is the enemy of good: reviewers nearly always find
  something to say, so a round that turned up only nits, or nothing that
  changes what ships, is a reason to stop. Small fixes that tests cover
  rarely need a new round; a fix that changes behavior or design does.
- Watch whether the rounds are making progress. Tell the owner as soon as
  they look like whack-a-mole (a fix undoes or reworks an earlier fix, each
  round finds new problems in the same area, or the findings come from the
  design rather than the code), and suggest a change of direction or a
  redesign instead of another round of patches. That usually calls
  for design input (below).

The owner decides each of these: no review at all, another round and its
reviewers, a change of direction. When you hand the prompt over, they also
decide the first round's number.

Pushing, opening or commenting on a pull request, and merging are all writes
to the shared repository: confirm with the owner first, as always. Dependabot's
pull requests follow the same path, one at a time, with the full `bun run
check` run on the branch first when it touches Rust or the build.

### Design input (owner, 2026-12-30)

When a design decision warrants it, ask for independent input before building
or patching further, without waiting for the owner to suggest it. Fill in the
prompt in `docs/DESIGN-PROMPT.md` and decide how many agents to ask (two by
default, one when the question is narrow), with a one-line reason.

When the `codex` and `grok` command-line tools are installed, run the agents
yourself (owner, 2027-01-02), following `docs/DESIGN-PROMPT.md` → Running the
agents yourself. The first round on a question needs no OK: tell the owner
what you're asking, how many agents you're running, which models and why. Ask
before a retry or another round. Without the tools, hand the prompt over as
one code block the owner can copy as it is, recommend a number of agents (the
owner decides), and wait for the answers.

Ask when one of these holds:

- Fixes keep causing problems in the same area, or a review's findings come
  from the design rather than the code.
- Several reasonable designs are left and none clearly wins, or the one you
  would recommend leaves a gap that could lose mail or data, expose something
  private, or often get in the person's way.
- There is a real choice between designs, and a wrong one is costly or hard
  to take back: how data is stored or migrated, sign-in, security, privacy,
  sending or deleting mail, payment. Touching one of these areas is not
  enough by itself.

Even then, don't ask when the code, the decisions table or a reference repo
already settles it, when the choice is small and easy to change later, or
when it is the owner's taste (how a screen looks or reads: that takes a
mockup).

- Settle what you can first: confirm the problem in the code, and try what an
  outside service does where you are allowed to.
- Keep your preference out of the prompt, and tell the owner outside it.
- Don't build the part in question until the owner has picked, or has said to
  go ahead without the input. Other work can go on.
- Check the answers against the code before relying on them, then bring the
  owner one recommendation with every remaining gap. The owner decides.
- Record the choice, and the options turned down, in the decisions table, and
  list it under "Decisions already made" in the next review prompt.

The prompt follows the privacy rules above: no real mail and no personal
details. It doesn't replace the review before a push.

### Issues filed on other projects

When a problem in a dependency or tool is reported to its project (an issue
or pull request we open on someone else's GitHub), it is tracked in
`docs/ROADMAP.md` → "Issues filed upstream" in the same session it is
filed (owner, 2026-11-26): the link, what it is about, the workaround this
repository carries for it and where that lives (file, flag or patch), and
what to do once it is fixed (remove the workaround, upgrade the
dependency). Filing is a write to another project: hand the owner a review
prompt for the text first (as for a pull request), and post only with their
OK. The text follows the privacy rules above (no real mail, no owner
details), and goes through the `declauding` and `unslop` passes. When a
tracked dependency is upgraded, check its entries; tick one when the fix has
shipped and the workaround is gone.

## Commands

| What | Command |
|---|---|
| Install JS deps | `bun install` |
| Run the app | `bun tauri dev` |
| Quick checks while working (what changed, fast tests only) | `bun run check:quick` |
| Everything (before a push that changes the UI; see the top of this file) | `bun run check` |
| Web checks only (format, lint, types, brand, Vitest) | `bun run check:web` |
| The app's name only in `brand.json` | `bun run check:brand` |
| The README's version notice against `package.json` | `bun run check:readme` |
| Reviewed security settings (`scripts/security.ts`; an exception carries `security-ok: <why>` on its line) | `bun run check:security` |
| Rust checks only (fmt, clippy, cargo test) | `bun run check:rust` |
| Rust tests only | `cargo test --workspace` |
| Frontend tests only | `bun run test` |
| Browser tests (Playwright, WebKit) | `bun run test:browser` |
| Format TS | `bun run fmt` |
| Regenerate TS bindings | `cargo test -p desktop bindings` |
| Try a published release on the Mac and in the VMs (`docs/DEVELOPMENT.md` → Releasing → Trying a release) | `scripts/drive/drive.sh` |
| Regenerate app icons (needs Xcode) | `scripts/build-app-icon.sh` |

### macOS keychain prompts in dev

macOS grants keychain access per exact build, so unsigned dev builds trigger
"mailboat wants to use your confidential information" after every Rust rebuild.
`.cargo/config.toml` runs `scripts/dev-run.sh`, which wraps the dev binary
in `target/debug/Mailboat.app` (so the Dock shows the real macOS icon) and signs
it with the owner's Apple Development certificate (free Apple ID: Xcode →
Settings → Accounts → Manage Certificates → + Apple Development). With it,
"Always Allow" persists across rebuilds. Without it, the script prints a
note and runs unsigned. Override the identity with `DEV_SIGNING_IDENTITY`.

Bun is the only package manager. Never run npm, yarn or pnpm, and never create
a second lockfile. Bun is installed with Homebrew (`brew install oven-sh/bun/bun`);
the version is recorded in `package.json` (`packageManager`, `engines`).

## Stack (decided — ask before changing)

- Tauri v2 (Rust) + React + TypeScript + Vite, Tailwind for styling.
- SQLite via `rusqlite` (bundled) with FTS5 for cache and search.
- `tauri-specta` generates `src/platform/tauri/bindings.ts` from Rust. Never
  edit that file by hand. A test fails if it is out of date.
- TanStack Query (IPC result caching), TanStack Virtual (lists), cmdk (the
  command palette), TipTap (the composer).
- OS keychain (`keyring` crate) for OAuth refresh tokens. Never store tokens
  in SQLite or plain files. Access tokens live in memory only.

## Layout

```
crates/core/   Pure Rust, no Tauri: db, gmail client, sync, auth, mail sanitizing.
               All sync/storage/query logic lives here and is tested here.
crates/windows-tray/
               No code: turns on Tauri's tray feature for Windows only.
src-tauri/     Thin Tauri layer: commands, events, capabilities, app setup.
src/           React UI, MonoCode layout: app/, features/<name>/{model,ui}, platform/, shared/.
```

Rust owns sync, storage, auth, sending and search. UI logic lives in TS.

## Reference repos

When unsure how to do something, do what these do, and say which you followed.
They are the owner's other projects, kept in their own source folder (ask
the owner where):

- MonoCode — a Tauri app. Project layout, command registration, SQLite
  setup, settings, packaging, visual language.
- Synara — Bun tooling and config (it is an Electron app, so only copy
  tooling from it).

## Multi-account rules (non-negotiable)

1. Every Gmail-derived record has an `account_id`. Gmail IDs (message, thread,
   label, historyId) are only unique per account. Tables use a surrogate
   integer `id` plus `UNIQUE(account_id, gmail_*_id)`. No table, map, cache or
   frontend store is keyed by a Gmail ID alone; the frontend uses surrogate IDs.
2. The unified inbox is a query, not a copy. Every list view goes through one
   query layer (`mail_core::db::query`) that takes an account filter
   (all / some / one).
3. System labels (INBOX, UNREAD, STARRED, IMPORTANT, SENT, DRAFT, SPAM, TRASH)
   unify across accounts. User labels stay per account, even with equal names.
4. Each account syncs independently: own worker, historyId cursor, backoff and
   error state. One failing account never blocks others or the UI.
5. Actions resolve the owning account and use that account's token. Bulk
   actions spanning accounts are split per account.
6. Show which account each item belongs to (account color on rows). Compose
   defaults From to the conversation's account.
7. Local FTS covers all accounts. Remote `q=` search fans out per account and
   merges by date.
8. Threads never merge across accounts.

The test `two_accounts_with_overlapping_gmail_ids` in `crates/core` guards
these rules. Keep it passing.

## Gmail / Google

- Gmail REST API only (no IMAP). Initial full sync, then `history.list`.
  An expired historyId (404) triggers a full resync.
- OAuth: desktop loopback redirect + PKCE. Scopes: `SCOPES` in
  `crates/core/src/auth/oauth.rs` (`gmail.modify` already covers drafts and
  sending, so `gmail.compose` is not asked for).
- Two kinds of OAuth client, both External:
  - The owner's own client (the one their copy of the app uses) and the
    clients people bring themselves (onboarding's own-credentials setup)
    stay in **Testing**, with each account's address added as a test user
    (decided with the owner, 2026-10-29; see the Architecture decisions:
    publishing needs a homepage and privacy URL and shows scarier screens).
    Each account clicks Continue past Google's "hasn't verified this app"
    warning once, and Google ends each account's sign-in after seven days,
    which is expected, not a bug.
  - Mailboat's own client, in a separate Google Cloud project, is the one
    for the paid version (`docs/GOOGLE-VERIFICATION.md`). It has been In
    production since 2026-11-07 (no test users, no seven-day limit), and
    Google approved its verification on 2026-12-13 for every sensitive and
    restricted permission in
    `SCOPES`. It must be recertified every year (`docs/CASA.md`). Never
    switch it back to Testing or change its user type. Google's approval
    email names what needs a new verification request: a new permission,
    or any change to the consent screen's configuration (its name, logo,
    home page, or the links to the privacy policy and terms), so ask the
    owner first. Editing the privacy policy's text at the same address is
    not one of them, but the policy must still say what the app does.
  Each account records which OAuth client it used (`accounts.oauth_client`)
  so a second, Internal client can be added later.
- Credentials are never committed. The app reads Google's downloaded client
  JSON from `~/Library/Application Support/com.nwoolls.mailboat/google-oauth-client.json`
  (Windows: `%APPDATA%\com.nwoolls.mailboat\`; Linux:
  `~/.config/com.nwoolls.mailboat/`), or from env vars
  `MAILBOAT_GOOGLE_CLIENT_ID` / `MAILBOAT_GOOGLE_CLIENT_SECRET`.
- Respect quotas: batch requests, exponential backoff on 429/5xx. Google
  charges the prices on its current quota page (`threads.get` 40,
  `messages.get` 60 full or 20 metadata) against 6,000 units per minute per
  user (the 15,000 limit is a second one, at older prices, that never
  binds); it enforces that as ~100 units/second with almost no burst, so
  `QuotaPacer` defaults to 90 units/s with 200-unit bursts, batches hold 5
  requests, and the rate halves on rate-limit errors. Check what Google
  charges in the project's Cloud Monitoring (`serviceruntime` quota
  metrics), not by watching refusals. Diagnostics: `~/Library/Logs/com.nwoolls.mailboat/sync.log` (Linux:
  `~/.local/share/com.nwoolls.mailboat/logs/sync.log`).

## Security

- Email HTML is sanitized in Rust (`mail_core::mail::sanitize`), then shown
  in an `<iframe sandbox>` without `allow-scripts`, with a per-message CSP.
- Remote images load by default (owner's decision, 2026-10-15; Settings →
  Viewing can make it "people you've written to" or "blocked"), except in
  Spam (always blocked, even for allowed senders) and Trash (blocked unless
  the sender is allowed). A per-sender "load" or "block" choice is
  remembered by address (global, not per account) and wins outside Spam.
  Known tracking pixels are always removed, and so are images on the
  reader's own computer or network (`mail::local_hosts`). The rule lives in
  `mail_core::mail::images`. Images of new mail that the rule would load
  are downloaded as mail arrives (`mail::prefetch`, on by default, like
  Apple Mail), so opening an email normally makes no request (an image that
  couldn't be fetched, or was evicted, still loads as the setting allows).
- Tauri capabilities stay as narrow as possible. Do not add plugins or
  permissions to the web side without a reason recorded in the commit.

## Codex review (monthly)

ChatGPT runs through OpenAI's `codex` command-line tool, which can't
promise no tools, so it's fenced in (docs/ROADMAP.md → Milestone 13,
Codex): every switch turned off per request, a sandbox (macOS's on the
Mac, bubblewrap on Linux where it's installed and allowed; none on
Windows, nor on a Linux without it), and a runtime check that pauses
ChatGPT when a switch it hasn't reviewed stays on. What was reviewed is
`crates/core/src/ai/codex_review.json`: one entry per system in
`platforms` (`macos`, `windows`, `linux`: date and Codex version), and
the lists every reviewed system showed together.

Each system is reviewed on its own, because what stops Codex differs
(the sandbox) and so can Codex's own tools. The owner runs all three on
the same day each month: the Mac in the repository, Windows and Linux in
their VMs with only Codex installed and signed in, using a test program
built on the Mac (`scripts/windows.sh codex-review`, `scripts/linux.sh
codex-review`; copy the file into the VM and run it there with the same
arguments as below, after `--`). Every system runs the full recheck, the
offline tests included, even when its lists match the Mac's (owner,
2026-11-26): they cost nothing on the subscription, and they're the only
check that catches a new tool, which comes with a Codex version (the
version in each VM can differ from the Mac's).

`bun run check` (and `check:quick`) stops when a system's review is over
31 days old, on the owner's machine (an empty, uncommitted
`.codex-review-enforce` file in the repository folder turns the failure
on; elsewhere it only warns). A system never reviewed only warns. When it
stops:

1. Stop and ask the owner before going on. The recheck makes a few small
   live requests on their ChatGPT subscription, with harmless input.
2. With their OK, run the recheck (ignored tests, in
   `crates/core/tests/ai_live.rs`):

   ```
   cargo test -p mail-core --test ai_live codex_ -- --ignored --nocapture --test-threads=1
   ```

   Ask the owner which ChatGPT model Settings → AI uses for writing; if
   it isn't "Default", run the live tests again with
   `AI_LIVE_CODEX_WRITING_MODEL=<that model>` set, so both runs cover what
   the app asks.

   - `codex_switches_are_as_reviewed` (offline): no switch stays on that
     the review doesn't list.
   - `codex_request_tools_are_as_reviewed` (offline): the tools in
     Codex's real request, captured by a local stand-in server with an
     empty Codex folder, are the reviewed ones, for every model on
     Codex's list (hidden ones too, as the app reads the list and as a
     fresh install would), the chosen writing model (set
     `AI_LIVE_CODEX_WRITING_MODEL` as above) and Codex's default. To list
     models as the app does, Codex opens its own folder, sign-in file
     included; the test never reads or copies it.
   - `codex_refused_models_are_still_refused` (one small live request
     per model, straight to Codex with the app's settings, since the app
     never asks a refused model): OpenAI still refuses each model the
     review lists as refused; if one is accepted, its tools need review.
   - `codex_cannot_*` (five tests, two small live requests each: the
     fast and the writing model): Codex can't write a file, run a
     command, reach the network, read a file planted in the home folder,
     or act through a helper agent.

   Never send real mail, and never read or copy Codex's sign-in.
3. Anything new or any test that fails: tell the owner what changed and
   what it can do before accepting it. If nothing changed, or the owner
   accepts the change, update `codex_review.json`: that system's entry
   under `platforms` (date, Codex version, and the `stays_on` and `tools`
   the two offline tests print for it), and the shared lists, which a test
   keeps equal to what all the systems showed together. Commit it with the
   results in the message, saying which system each came from.

## Testing

- Rust: `cargo test` against Gmail API JSON fixtures in
  `crates/core/tests/fixtures/gmail/`, with `wiremock` standing in for Google.
  Fixtures and test data are always made up (see "Real mail never goes in the
  repository").
- Frontend logic: Vitest, files named `*.test.ts(x)` next to the code.
- UI behavior unit tests can't see (animation, layout, scrolling):
  Playwright in WebKit (the macOS web view's engine), `tests/browser/`.
  `harness.tsx` mounts real components with the Rust side faked by
  Tauri's `mockIPC`, answering with demo mode's mail (`demo/mail.json`,
  via `tests/browser/demoMail.ts`); pick the setup by URL (`?mode=…`). Measure what's
  painted: sample in a `ResizeObserver` created after the component's,
  not at the start of a frame. Before trusting a new test, put the old
  behavior back and see it fail. One-time setup: `bunx playwright install webkit`.
- Flaky tests: a test that fails and then passes with no change to the
  code, in CI or locally, is recorded in `docs/ROADMAP.md` → Flaky tests
  in the same session it is seen (a new entry, or a dated line on the
  test's entry): where it failed (the CI run's link, or the local check
  and branch), the error from the log, and what happened when it was run
  again. Read the log first; a failure is never called flaky until the log
  shows it has nothing to do with the change. Flaky Test Spikes close the
  entries, on the owner's word. To fix one, follow `docs/DEVELOPMENT.md` →
  "A browser test that fails now and then" (CI's trace, a separate
  worktree, reproduce, force the timing, fail without the fix). Loading
  the machine with `gitleaks` is one of its steps: ask the owner each time
  before running it. On the owner's Mac, never use more workers and
  load processes in total than it has performance cores
  (`sysctl -n hw.perflevel0.physicalcpu`; 8 now), other sessions' included
  (owner, 2026-12-31; it was 4 while browser tests crashed macOS's window
  server). The crashes came from trace screenshots, which capture the
  page's window up to 20 times a second: they stay off outside CI
  (`playwright.config.ts`). Never turn them on for a whole run here;
  `PW_TRACE_SCREENSHOTS=1` is for one test on 1 worker.
- Web tests are written robust from the start (owner, 2026-12-02). Most
  flaky failures so far came from patterns the suite has since replaced,
  so a new or changed Vitest or browser test must not bring them back.
  Before writing one, read the tests beside it and reuse their helpers,
  read `docs/DEVELOPMENT.md` → Check and "A browser test that fails now
  and then", and skim the "Fixed" lines in `docs/ROADMAP.md` → Flaky
  tests for the area you're touching. What the suite has adopted:
  - Wait on the page's state, a frame or an event, never a set time
    (`waitForTimeout`) before a check. A wait counted in frames has a cap,
    so it fails with its own message rather than the test's timeout.
  - Motion and animation run on the test's clock (`tests/browser/time.ts`:
    `driveTime`, `advance`, `holdTime`). A wait for animations counts only
    running ones (one that holds its end state stays in `getAnimations()`)
    and takes start events as motion.
  - An answer from the faked Rust side that a check races is held until
    the test releases it (`&ideas=held` and `__releaseIdeas()`), rather
    than hoping the check comes first. The harness's delays
    (`&openDelay`, `__listDelay`) are timers: they play a slow answer, but
    a check that must come before the answer needs a release like
    `&ideas=held`.
  - Something short-lived (a fading copy, a first frame) is read from a
    record the page or test keeps as it happens, not looked for on screen
    later.
  - Focus that arrives a frame late (TipTap's editor) is waited for before
    typing; text goes in as one step (`keyboard.insertText`) when undo or
    timing depends on it; the pointer is moved away before a check that
    hover could change.
  - In the reader, a key pressed during a smooth scroll goes on from where
    that scroll is heading, so a test waits for the reader to stand still
    (`scrollSettled`, `atFirstEmail` in `reader-keyboard.spec.ts`) before
    reading a position or pressing the next key, and forces late or lost
    scrolls (`lateSmoothScrolls`, `setScrollDelay`,
    `setDropSmoothScrolls`) when the case depends on them.
  - A test that depends on a race makes the race happen every run (a held
    answer, a late scroll, a stall in the test), so it fails without the
    fix instead of needing a slow runner.
  - Vitest: a loop over thousands of frames or cells checks once per
    draw or at the end, not with an `expect` per item.

  The regular suite isn't made slower for this: slowed pages and stalls
  stay out of `bun run check` unless a test needs one to force its own
  race. A new or changed browser test that checks timing, motion, scrolling
  or focus is tried before the branch's first review: on its own with
  `--repeat-each` (at most one worker per performance core), and once on the slowed page
  (`bun run test:browser:slow` on that file only). One changed after that is
  tried again before the push, that test only.
- Windows-only behavior: `tests/browser/windows-*.spec.ts` run in Chromium
  (WebView2's engine) with `data-platform="windows"` set; the rest stay in
  WebKit. One-time setup: `bunx playwright install chromium`.

## AI and AI apps (built)

AI (built in the AI Spike, see `docs/ARCHITECTURE.md` → AI): summaries and
a writing assistant through Apple Intelligence (on-device, the default) or the
owner's Claude / ChatGPT subscriptions via the `claude` and `codex` CLIs. Mailboat
holds no AI keys or tokens. Rules: every request runs with all tools off
(Claude: none at all; Codex can't promise that, so it's fenced in
instead, see "Codex review" above);
mail goes to a cloud model only when the owner chose that provider for the
feature; never send AI output without the owner seeing it in the editor;
never log prompts or answers. API keys (keychain, like Google tokens) could
be added later as another provider.

The MCP server exposing Mailboat's mail to AI apps is built (Settings → AI →
AI apps, `docs/AI.md`): off for every account until the owner turns it on,
search and read plus saving drafts, never sends, Spam and Trash never shared.
