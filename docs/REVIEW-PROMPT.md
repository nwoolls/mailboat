# Review prompt

Before a branch is pushed, a pull request opened, or an update pushed to one,
the owner has it reviewed by an independent agent. The agent that wrote the
change gives the owner this prompt, filled in for the branch, and waits for
the reviews. See "Pull requests" in `AGENTS.md`.

How the owner and the writing agent use it:

- The writing agent fills in the three marked parts (what the branch does,
  what is already decided, what to look for) and hands the prompt over as one
  code block. Everything else stays as it is, so reviews stay comparable
  from one branch to the next.
- The writing agent says how many reviewers the branch needs: two by
  default, one or none when the risk is low ("Pull requests" in `AGENTS.md`
  says when). When the prompt is handed over, the owner decides, and runs
  that many reviewers, if any. Each returns one Markdown block.
- Always hand over the "How to report" section word for word, even in a lean
  prompt for a small change. A shortened version ("return one Markdown
  block") let a reviewer answer with loose headings and several fences, which
  can't be copied back in one go. Keep "What the writing agent already ran"
  too: it is short, and it stops reviewers repeating checks or claiming a
  green run they did not make.
- The writing agent checks every finding against the code before acting on
  it: it fixes it, rejects it with evidence, or asks the owner. A finding is
  not true because a reviewer said so. Rejected findings and the reasons go
  in the pull request, as with Copilot's comments.
- After each round, the writing agent advises what comes next: stop, another
  round with one reviewer or with two, or a change of direction
  (`AGENTS.md`). For a later round on the same branch, hand over the whole
  filled-in prompt again, with a "What changed since the last round" section
  inside it that lists the fixes to verify first. The prompt is always
  handed over whole, never as a part to add to an earlier one, so the owner
  can copy one block as it is.
- The writing agent commits the branch before handing the prompt over, and
  reviewers work in their own `git worktree` under `/tmp`, never in the main
  folder. Reviewers who switched branches or ran the tests in the main folder
  have moved the writing agent's branch under it and made the browser tests
  collide on their fixed port (this happened in the Milestone 16 reviews).
  Reviewers run no browser tests: say so in the prompt.

## Running the reviewers yourself

The writing agent runs the reviewers through the `codex` and `grok`
command-line tools when they are installed, so the owner doesn't have to copy
prompts and reviews (owner, 2026-12-30). A branch's first review round needs
no OK, with one reviewer or two: the writing agent tells the owner how many
it is running, which models and why (owner, 2027-01-01). A retry, another
round or skipping the review still needs an OK.

Which reviewers to use (owner, 2026-12-31):

- When the change calls for two: Grok, and Codex at medium effort.
- A small, well-tested change: Grok alone, or Codex at medium effort.
- Codex at high effort uses much more of the plan's allowance. Use it
  only when the change needs it, such as one to sign-in, stored data, or
  sending and deleting mail, and say why.

Steps:

1. Commit the branch. Make a detached worktree for each reviewer
   (`git worktree add --detach /private/tmp/review-<topic> <branch>`) and run
   `bun install --frozen-lockfile` in it. When Rust changed, copy the build
   folder too (`cp -cR <branch's folder>/target <worktree>/target`), so the
   reviewer doesn't build from nothing.
2. Fill in the prompt below and save it outside the repository. Replace its
   "work in your own copy" section with one that says the reviewer is already
   in its own copy, and must not make or remove worktrees or touch any other
   folder.
3. Run the reviewers in the background:

   ```sh
   codex exec --ignore-user-config -m gpt-6.1-sol --effort medium \
     -s workspace-write --web-search cached --no-subagents \
     -C <worktree> -o <review>.md - < <prompt>.md

   # from inside the worktree; the review is the JSON's "text"
   grok --prompt-file <prompt>.md -m grok-4.5 --effort medium \
     --sandbox read-only --always-approve --no-memory --no-subagents \
     --disable-web-search --output-format json > <review>.json
   ```

   Keep both sandboxes on. Codex's blocks local servers, so the Rust tests
   that use `wiremock` fail there: say so in the prompt. Grok's
   has let the Rust and web tests run.
4. Check every finding as above. Tell the owner each one, what was done about
   it, and where the full review is saved.
5. Remove the worktrees you made.

## The prompt

````text
You are reviewing the git branch `<branch>` in the repository at <path to the
repository> (<one line on the project>). The branch is committed; review ALL
of its changes relative to `origin/main` (see below).

## FIRST: work in your own copy of the repository (mandatory)

The main folder <path to the repository> is in use by another agent right
now. Anything that changes its checked-out branch, its files, its index or its
stash corrupts that agent's work. So:

- NEVER run any command that changes the main folder's state: no
  `git switch`, `git checkout`, `git stash`, `git reset`, `git restore`,
  `git clean`, `git merge`, `git rebase`, `git commit`, `git pull`, `git push`,
  `git update-ref`, `git tag`, `git branch -f` / `-d`, `git worktree prune`,
  no formatter, no installer, no `bun run changeset`. Reading is fine from
  anywhere: `git log`, `git show`, `git diff`, `git branch`, `cat`, `grep`.
- Make your own working copy FIRST, outside the main folder, at the branch:

    git -C <path to the repository> worktree add --detach /tmp/review-<name> <branch>

  Then `cd /tmp/review-<name>` and run EVERYTHING there. If you need
  dependencies, `bun install --frozen-lockfile` inside your worktree is fine
  (it only writes there).
  If that folder already exists (another reviewer's copy), pick another name
  (`/tmp/review-<name>-2`) and leave the existing one alone. Wherever this
  prompt says `/tmp/review-<name>`, use the exact folder you ended up with and
  nothing else: that is the only folder you may remove at the end.
- Do NOT run the browser tests (`bun run test:browser`, `bun run check`, or any
  Playwright command). They bind a fixed port (1436) that the other agent may
  be using. If a browser test matters for this branch, say so in your report
  instead of running it.
- Do NOT edit, format or delete files, even in your worktree: report, do not
  fix. If you want to try a change, copy the file to `/tmp/scratch-<name>`
  first.
- When you finish, remove your copy:
  `git -C <path to the repository> worktree remove --force <the folder you created>`,
  and confirm with `git -C <path to the repository> worktree list` that only
  the main folder (and any worktree that was already there) remains. Say in
  your report that you did.

Review ALL changes on the branch relative to `origin/main`. The local `main`
branch is often behind, and comparing against it shows other people's merged
work as part of this branch. Fetch first, scoped so it changes only the
`origin/main` reference (no tags, no pruning):

    git -C <path to the repository> fetch --no-tags --no-prune origin main


Then, from inside YOUR worktree (its `HEAD` is the commit you were asked to
review, even if the branch moves later; write that commit down in your report):

  git rev-parse HEAD
  git diff origin/main...HEAD        (what the branch changes)
  git log origin/main..HEAD          (commit messages)

## Read first
- AGENTS.md (project rules: privacy of real mail, multi-account rules, Rust
  and TypeScript conventions, brand rules, docs rules).
- <the roadmap section or items the branch is about, in docs/ROADMAP.md>

## What the branch does                                      [fill in]
<A numbered list of what the change is meant to do, in plain words. This is
the spec the reviewer checks the code against.>

## Decisions already made; do not re-raise them as findings   [fill in]
<The owner's choices and the settled trade-offs, each with a short reason.
Anything deliberately left for a later item. Findings the writing agent
already rejected in an earlier round, with the reason.>

## What to look for (most important first)                    [fill in the specifics]
- Correctness bugs and race conditions. <Name the riskiest functions and the
  states or orders of events that worry you.>
- The multi-account rules in AGENTS.md: everything keyed by the surrogate
  `account_id`, one account's failure never affecting another's.
- Security and privacy. Nothing logged that shouldn't be (no tokens, no email
  content). No real mail details anywhere in the diff, commit messages, tests
  or docs (real names, senders, companies, subjects, counts, screenshots:
  only made-up data on reserved domains and demo people are allowed). Nothing
  about the owner's Apple developer or code-signing accounts (names, team or
  key IDs, certificate details, file paths) and no credentials or keys. The
  brand rule in AGENTS.md: the app's name is written by hand only where it
  allows (`brand.json`, Tauri's config files, the docs, the website's pages,
  the artwork), and comments say "the app".
- Tests: do they prove what the roadmap and docs claim? Name any test that
  would still pass with the change taken out. Name anything promised but
  untested.
- Regressions around the touched code, and accessibility of any new UI.
- Dependencies and workflows: anything added, its license (GPL-3.0-only
  project), install scripts, and whether workflows keep the repository's
  hardening (pinned actions, least-privilege permissions, no untrusted input
  in shell commands).
- Docs: ROADMAP.md, ARCHITECTURE.md (decisions table), DEVELOPMENT.md and any
  other doc the change touches must match what the code now does. Flag any
  statement that is false or no longer true, any ticked item that isn't done,
  and clear AI-writing tics in prose a person will read (do not rewrite them).
- The changeset: empty only if nothing the app outputs or does changed, or if
  it fixes a problem that came in after the latest release (`.changeset/README.md`). Name
  any change in the diff that does change it, visible or not, and say if the
  changeset's sentence is false or missing it.
- Code quality: dead code, duplicated logic, wrong or excessive comments.
  Skip matters of taste.

## Run these and report real output
- `bun run check:privacy` and `bun run check:brand`
- <the test commands that cover the change: `cargo test -p …`, `bun run test`,
  …. Never a browser test: if browser coverage matters, say so in the report>
- `bun run fmt:check`, `bun run lint`, `bun run typecheck`
- `cargo clippy --workspace --all-targets -- -D warnings`, in your worktree (it
  only writes the worktree's own ignored `target/` folder)

## What the writing agent already ran                          [fill in]
<State truthfully what was run on this tree: "the full `bun run check`
passed", or "`check:quick` and the changed tests passed; the rest runs
before the push", or "not run: the change is documentation", and so on.>

Do not run the full `bun run check` yourself (it includes the browser tests:
see the worktree rules above). Never claim something passes without having run
it.

## How to report
Return the whole review as ONE Markdown code fence: a single block, and
nothing outside it, not even a line of introduction or a sign-off. Open it
with FOUR backticks and `md` and close it with four backticks, so that any
code snippet inside the review, which uses three, can't end the block early.
Do not split the review into several fences. Inside it use these sections:

1. **Verdict**: one line: ready to push / ready after the listed fixes / needs
   rework.
2. **Findings**: a numbered list, most severe first. For each: severity
   (blocker / should-fix / nit), `file:line`, what is wrong, a concrete
   triggering scenario, and a suggested fix described in words or a short
   snippet (do not apply it). Include only findings you verified by reading
   the code or running something; mark anything unverified as "unverified"
   and say what would settle it. Do not repeat the decisions listed above.
3. **Questions for the owner**: only decisions that are genuinely theirs.
4. **Checked and fine**: a short list of the risky areas you examined and
   found correct.
5. **Commands run**: each command and its result in one line, including your
   worktree creation and removal.

Keep it factual and specific. No praise, no restating the diff.
````
