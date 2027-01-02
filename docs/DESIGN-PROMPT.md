# Design prompt

Some decisions are worth a second opinion before the code is written, or
before it is patched again. The agent doing the work fills in this prompt for
the decision and puts it to one or two independent agents. It runs them itself
when it can (below), and otherwise gives the owner the prompt and waits for
the answers. See "Design input" in `AGENTS.md`, which says when to ask.

A review (`docs/REVIEW-PROMPT.md`) checks code that exists. This asks which
design to build.

How the owner and the working agent use it:

- The working agent commits the work the prompt describes, fills in every
  `<…>` and removes the `[fill in]` marks. Everything else stays as it is. A
  prompt handed to the owner is one code block, fenced with four backticks so
  a snippet inside can't end it early.
- The filled-in prompt follows the privacy rules in `AGENTS.md`: no real mail,
  no numbers measured on a real mailbox, no keys and no personal details.
  Describe what was observed in general terms.
- Before asking, the working agent settles what it can by itself: it
  confirms the problems in the code, and tries out how an outside service
  behaves where it is allowed to. The prompt separates what was observed,
  what is documented and what isn't known.
- The prompt doesn't say which option the working agent prefers, or which one
  the owner is leaning toward. The options are in no particular order, each
  described fairly, and the prompt asks for better ones. The working agent
  tells the owner its own preference outside the prompt, if it has one.
- The working agent says how many agents to ask, with a one-line reason: two
  by default, since the second may see a gap the first missed, and one when
  the question is narrow. When the prompt is handed over, the owner decides.
  Each agent gets the same prompt and doesn't see the other's answer.
- When the answers are back, the working agent checks what they claim against
  the code, and runs the tests they depend on where it can. An answer isn't
  right because both agents gave it. It then brings the owner one
  recommendation in plain language: what the person using the app would see,
  every gap that remains, and where the agents disagreed and why.
- The owner picks. The choice goes in the decisions table in
  `docs/ARCHITECTURE.md` with the options turned down, and in the next review
  prompt under "Decisions already made".
- One round is usually enough. Ask again only when a new fact rules out the
  design that was picked, and with the owner's OK.
- Nobody builds the part in question while the answers are out. Other work can
  go on.

## Running the agents yourself

The working agent runs them through the `codex` and `grok` command-line tools
when they are installed, the same way it runs reviewers (owner, 2027-01-02). The first
round on a question needs no OK: the working agent tells the owner what it is
asking, how many agents it is running, which models and why. A retry or
another round needs an OK.

Choose the models as `docs/REVIEW-PROMPT.md` → Running the reviewers yourself
says. Two agents are Grok, and Codex at medium effort. One is either of them.
Use Codex at high effort only when the decision needs it.

1. Make one detached copy of the code at the commit the prompt names
   (`git worktree add --detach /private/tmp/design-<topic> <commit>`). Both
   agents can share it, since they only read.
2. Save the filled-in prompt outside the repository, with that copy as its
   `<path>`. Add to its rules that the agent must not make or remove worktrees
   or start other agents. Grok can't search the web with the command below, so
   also ask for every fact about an outside service that the agent couldn't
   check.
3. Start each agent as a background job of its own, from inside the copy:

   ```sh
   codex exec --ignore-user-config -m gpt-6.1-sol --effort medium \
     -s read-only --web-search cached --no-subagents \
     -C <copy> -o <answer>.md - < <prompt>.md

   # the answer is the JSON's "text"
   grok --prompt-file <prompt>.md -m grok-4.5 --effort medium \
     --sandbox read-only --always-approve --no-memory --no-subagents \
     --disable-web-search --output-format json > <answer>.json
   ```

   Keep both sandboxes on.
4. When every agent has finished, check the answers and bring the owner one
   recommendation, as above. Say where the full answers are saved.
5. Remove the copy you made.

## The prompt

````text
You are giving an independent design opinion, not a code review. <One or two sentences: which part of the app, and why it is being asked now.> The owner wants to know which design is right, ideally one with no catches or gaps. Say plainly if no such design exists, and which remaining gap is the most acceptable.

The app is <one line on the project>. The code is at commit `<commit>` on the branch `<branch>`, checked out in <path>. The files in that folder may change while you read, so read the code at that commit: `git -C <path> show <commit>:<file>` and `git -C <path> grep <text> <commit>`.

## Rules
- READ ONLY. Other agents are working in <path> and in <path to the main folder>. Change no files anywhere on this computer, including the app's data and settings, and run no command that changes files, branches, the index, the stash or worktrees. No builds, tests, formatters or installers. `cat`, `grep`, `git show`, `git diff` and `git log` are fine.
- Do not look for, open or read credentials, keys, tokens or anyone's mail, whether in files, in the app's data or through connected tools (mail, a signed-in browser, other accounts). If you come across any, leave it out of your answer. Put no real names, addresses or mail details in the answer; use made-up examples.
- Reading public documentation on the web is fine. Send nothing else to any outside service, and put no names, addresses or project details in a search.
- Write no code into the repository. Short sketches in your answer are welcome.

## Background                                                [fill in]
<What the reader needs to know to judge the design, in plain words: what this part does, step by step, and what it talks to. Assume they have never seen the project.>

## The problem                                               [fill in]
<What goes wrong, or what has to be decided. If it was tried before: what each attempt did and which problems it caused, saying which ones were confirmed in the code.>

## Facts                                                     [fill in]
<Three lists. Observed: what was tried, when, and what happened (the reader can't check these). Documented: with links. NOT known yet: what nobody has tried.>

If your answer depends on something unknown, say so, and say exactly which test would settle it.

## Constraints                                               [fill in]
<What any design must keep to: the project's rules that apply (from AGENTS.md), decisions already made that stay, what must never happen to the person using the app, and how much effort this is worth.>

## Options so far                                            [fill in]
In no particular order. Combine or change them, or propose something better. The code, the docs or the commit messages may already follow one of these. That doesn't mean it has been chosen: judge it like the others.

<A, B, C…: each in two to four sentences, described fairly, with no hint of which one is preferred. Include leaving things as they are when that is a real choice.>

## Read                                                      [fill in]
- AGENTS.md (the project's rules)
- <the files, docs, decisions-table rows, commits and outside documentation that matter>

## What to work through                                      [fill in]
Walk each serious option through every case below, and say what the person sees and what is stored or sent:
<A numbered list of concrete cases: the usual path, each failure, quitting or crashing halfway, being offline, two things at the same time, undoing it, several accounts, upgrading from a released version, each operating system. Leave out what doesn't apply.>

Add any case that is missing.

## How to report
Return the whole answer as ONE Markdown code fence: a single block, and nothing outside it, not even a line of introduction or a sign-off. Open it with FOUR backticks and `md` and close it with four backticks, so that any code snippet inside, which uses three, can't end the block early. Do not split the answer into several fences. Inside it use these sections:

1. **Recommendation**: the design you would build, in a few plain sentences. The owner isn't reading the code, so avoid jargon here.
2. **Gaps that remain**: every one, how likely it is, what the person would see, and how they would recover. Write "none" only if you checked every case above.
3. **How it works**: what is stored where and when, what each screen shows, and what each outcome leads to. Precise enough to build from.
4. **The cases**: a table with every case above for your recommended design.
5. **Why not the others**: for each other option, the case that decides against it.
6. **Size**: roughly what gets added and what gets removed compared with the code as it is now.
7. **Tests**: the few that would prove the design, and anything to try before building it.
8. **Confidence**: how sure you are, and what would change your mind.

Tell apart what you verified in the code, what you took from the facts above, and what you are assuming.
````
