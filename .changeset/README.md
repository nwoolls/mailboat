# Changesets

Every pull request that changes the app adds a small file here, saying what
kind of change it is and what to tell people. At release, the files become
the new version number and `CHANGELOG.md`.

At release, the sentences are grouped and merged into readable notes
(`docs/DEVELOPMENT.md` → Releasing → Curating the release notes), so write
each one to stand on its own; it doesn't need to repeat what a related
change already says.

Make one with `bun run changeset`, or write it by hand:

```md
---
"desktop": minor
---

A sentence for people, in plain words: what they can do now, or what was fixed.
```

- `patch`: a fix. `minor`: something new or changed. `major`: a break (while the
  version starts with 0, a `minor` is how a release says "new things").
- A fix nobody would see (a security cleanup, a stricter check on input) is
  still a `patch`: it changes what the app outputs or does.
- A dependency update that changes nothing in the app, such as a security fix
  for a flaw the app can't run into: make an empty one, and say in the pull
  request how you checked. If the app could run into the flaw, it's a `patch`.
- A fix to a problem that came in after the latest release, beta or stable:
  make an empty one, since nobody using a release has seen the problem. Say
  in the fix's roadmap entry when the problem came in. If a beta has it, the
  fix is a `patch`, and the stable release's notes leave it out.
- A pull request that changes nothing the app outputs or does (docs, tests,
  tooling, the website's text): make an empty one with
  `bun run changeset --empty`.
- Never write real mail details, names or companies in one (see `AGENTS.md`).
