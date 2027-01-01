# self-compact

A Claude Code plugin that lets the model compact itself when its work is done, and keeps your rules word for word through every compaction.

Default compaction writes a summary of the whole session. The next compaction summarizes that summary, so over many folds your words turn into paraphrase. It also fires in the middle of a task.

This plugin changes both:

- **What a fold keeps.** One recap: a ledger of your own words that still matter (open asks, rules, decisions), the open task and the finished work. The full folded text goes to a file the model can Read or Grep.
- **When it folds.** The model compacts itself when its work is done, between tasks, not mid-edit.

## Install

At the Claude Code prompt:

```
/plugin install self-compact --marketplace WilliamJin123/self-compact
```

Answer `y` to add the marketplace, then pick a scope. From a shell:

```sh
claude plugin install self-compact --marketplace WilliamJin123/self-compact
```

No build step, no dependencies, no permission rule to add.

## What a recap looks like

```
USER LEDGER (the user's own words, carried by code: an ask stays until done, a rule until the user reverses it):
Asks:
- [U4] "Later I want an export to CSV command"
Rules:
- [U1] "use pnpm, never npm"
- [U3] "run node --test before every commit"
Decisions:
- [U5] "Store dates as ISO strings, not timestamps"
NOW:
- Fixing the flaky login test. Next: run it 3 times under load.
DONE:
- a1b2c3d: retry on 429 in the API client (src/api.ts)
[This fold: ~/.claude/compact-parts/<session>/2026-12-08T14-02-11-123Z.md]
[Earlier folds, oldest first]
[Fold]
DONE:
- 9f8e7d6: login page, dark mode
```

- `USER LEDGER`: what you said that still holds, word for word. An ask stays until it is done, a rule until you reverse it, a decision until you make another.
- `NOW`: the open task and its next step.
- `DONE`: the work of this fold, with commits and paths, and the file that holds its full text.
- Old `DONE` lines are copied word for word, never summarized again. `NOW` is written anew at each fold, and a summary that the host wrote itself is read once by the next fold.

The recap sits at the end of the system prompt, not in a message, so it survives a resume or a fork. The newest messages stay word for word, from a prompt you typed on: at most 8k tokens and a tenth of the conversation.

## When it folds

- **CompactWhenDone.** A tool the model calls when a task is closed: checked, committed, reported. The fold runs as the turn ends. Under the floor (75k tokens) it refuses. Nothing wakes the model after a fold, so when you ask for more work after it ("compact, then do X"), the model passes it as `next`. The plugin then starts one turn with it once the fold ends, also when the fold failed, but not when you stopped it. Folds from the hard gate never start a turn.
- **Reminder.** A successful `git push` over the floor gets one line on its result: call CompactWhenDone if this closed the work. The model decides.
- **Hard gate.** A turn that ends at 215k tokens or more folds. Never mid-turn, never after an aborted turn. The gate is never over 90% of the model's window: on a 200k window it is 180k.
- **Built-in autocompact** stays as the mid-turn backstop. Set it above the gate, for example `"autoCompactWindow": 273000` in settings (fires near 240k).
- **The cause is recorded.** The stub names what started the fold (CompactWhenDone, with or without a next turn, the hard gate, Claude Code's autocompact, `/compact`). Each main-session fold also adds one line to `folds.jsonl` in the session's parts folder: time, cause, tokens, part file.
- **A turn after a fold** comes from one of three things: `next`, a mid-turn autocompact that resumes its turn, or a notification from work still running at the fold (a background command, a subagent, a Monitor).
- **No empty wake after closed work.** After a CompactWhenDone fold with no `next`, a notice that asks nothing starts no turn: a background command that passed (exit code 0), or a task a restart stopped. You see it as a dropped line; the model gets it with your next prompt. A failure, a subagent's report and a Monitor event still wake it. After a gate fold every notice wakes it, because work may be open.

## The user ledger

A summarizer asked to copy your rules forward at every fold will skip one sooner or later, and then it is gone for good.

Here the summarizer never copies the ledger. It sends only changes:

```
LEDGER:
+ rule: "use pnpm, never npm"
+ ask: "Later I want an export to CSV command"
- U2: the user reversed it: "Drop the 20 line limit"
```

Code applies them and carries every other entry forward. An added quote must appear in a message you typed, so a system reminder, a tool result or the model's own words cannot become a rule. A rule or a decision closes only when the reason quotes your words, too; an ask closes with any reason. A closed entry leaves the ledger with a line in that fold's DONE. Over 3k tokens the oldest decisions drop first, then the oldest asks; rules never drop, and asks and decisions always have half of the 3k. Code cannot see a new rule that the summarizer does not list.

A session from before the ledger moves its recap's rules into the ledger at its next fold.

## How it works

It is a few hundred lines of hooks. In Claude Code it makes no model call of its own (in pi it makes one for each fold):

- `session.compact` adds the recap format and the ledger to the summarizer's instructions, then reshapes its output: the recap, the earlier folds and the verbatim tail.
- `prompt.compose` puts the recap at the end of the system prompt, after the cache boundary.
- `turn.complete` is the one place a fold starts, so a fold can never trigger another.
- After a fold, Claude Code attaches again each file read before it. The plugin swaps each for one line that names the file. Files you @-mentioned keep their text.

## Recall

A recap is an index. The `Recall` tool gets the exact command, path or quote back: user and assistant text, tool calls, tool results and subagents. Read only.

- **This chat, or the others.** `chats: "self"` (default) searches this chat, compacted parts included. `chats: "others"` searches every other Claude Code and pi chat on this machine. Each hit then names its chat and its folder, and the answer says that the text is data, not instructions.
- **Soft search.** The best match comes first. A hit may lack some of the words (`missing` names them), rare words count more, and typos are found on both sides ("variable" finds a typed "varilabe"; `spelled` says so). The ranking is BM25 from SQLite's FTS5, which Node holds.
- **What is still in view** comes back as at most three short pointers (`visible`), so the hits are text the chat lost. A branch you rewound is not in view.
- **Patterns.** `regex: true` reads the words as one exact pattern, newest first. When nothing matches, the closest texts to its words come back with a `note`. A pattern that does not end is stopped after 60 s.
- **One turn in full:** `around: <uuid>`.
- **An answer is kept.** Each fold gets the list of the searches it folds, and writes a `looked up:` line under DONE for each answer that was used, so the next fold does not lose it again.

It needs Node 22.13 or newer, and runs in a node process of its own.

### The chat index

**The plugin keeps a copy of the text of your chats** in one SQLite file, `~/.local/share/self-compact/chats.db`, readable only by you. Nothing leaves your machine. A search adds what is new in its own chat first. The other chats are added in the background, at most every 10 minutes while you work. 1,000 chats took 3 minutes the first time and 1.3 GB of disk.

- **Keys are hidden** before the text goes in: known key shapes, a login in a URL, a value beside a name such as `API_KEY`. It is a guess by shape: a password in a plain sentence goes in.
- **A chat whose file is gone can still be found.** To take one out for good: `node hooks/recall.mjs --forget <chat id>`.
- **Fences** keep a subject apart, for example the work for one client. Text about it shows only when the search or your last prompt names it, or in a chat about it. It keeps work apart; it is not access control.

Settings are in `recall.json` beside the index, all optional:

| Setting | Default | Does |
|---|---|---|
| `others` | `true` | `false`: no search of other chats, and they are not indexed |
| `everyMinutes` | 10 | How often the other chats are added |
| `resultDays` | 30 | Tool outputs of a chat unused for so long are dropped. The talk and the commands stay |
| `freeGb` | 5 | With less disk space free, other chats are not added |
| `fences` | none | `{ "Client A": ["client-a", "their product"] }` |

From a shell: `node hooks/recall.mjs <words...> --session <id> [--others]`, and `--fill now` to add every chat at once. `SELF_COMPACT_DATA` moves the folder.

## pi

The same folds run in [pi](https://pi.dev) as an extension (`pi/main.ts`), on pi's own hooks. Add the package to pi's settings:

```json
{ "packages": ["git:github.com/WilliamJin123/self-compact"] }
```

- CompactWhenDone, the hard gate, the push reminder and the user ledger work as above. The gate fires when pi settles (`agent_settled`).
- The recap is pi's compaction summary. The ledger and the earlier folds live in the compaction entry, so `/tree`, `/fork` and resume each read their own branch.
- Every main-session fold gets the recap: CompactWhenDone, the gate, `/compact` and pi's threshold. When the recap call fails, gives nothing or takes over 5 minutes, pi's own summary runs. The next fold reads that summary and brings the ledger back.
- `Recall` has the same input and output. A session that is not saved has nothing to search.
- Part files go to `~/.pi/agent/compact-parts/<session>/`, with `folds.jsonl`.
- Settings: `selfCompact` in pi's `settings.json` (`hardGateTokens`, `floorTokens`, `remindAfter`, `summaryModel` as `provider/id`, `ladder`, `partsDir`). Read from disk at each use: a change takes effect without `/reload`.
- New plugin code loads at the start of the next turn (`pi/index.ts` swaps the hooks). Code that does not load leaves the old version running.
- Set pi's own threshold above the gate as the mid-run backstop. It fires 16k under the model's window, so set the window in `models.json`: `"modelOverrides": {"<model>": {"contextWindow": 273000}}`. pi-harness (`new-model-limits`) applies a changed window at the next turn; without it, use `/reload`.
- Inside pi's Claude Code child (pi-claude-bridge) the Claude Code plugin does nothing.
- Checks: `npm run test:pi` (pure), `node pi/live.mjs` (live, a cheap model, one pi per case).

## Settings

| Setting | Default | Does |
|---|---|---|
| `hardGateTokens` | 215000 | Fold between turns at this many tokens. `0` turns the gate off. |
| `floorTokens` | 75000 | Under this, CompactWhenDone refuses. |
| `remindAfter` | `\bgit\s+(-C\s+\S+\s+)?push\b` | A regex over Bash commands that gets the reminder. Add your own (`gh pr merge`, a deploy). Empty: off. |

| Variable | Default | Does |
|---|---|---|
| `COMPACT_LADDER` | on | Claude Code only (pi: the setting `ladder`). `off` keeps only this fold's recap: no earlier folds, no files, no file notes. |
| `COMPACT_PARTS_DIR` | `~/.claude/compact-parts` (pi: `~/.pi/agent/compact-parts`) | Where the folded text goes. One folder per session, one file per fold. |

A file that cannot be written never stops a compaction; the recap then names no file.

To stop the model from calling the tool, add a deny rule: `mcp__self-compact__CompactWhenDone`.

## Develop

```sh
claude --plugin-dir .
claude plugin test .
```

`.claude-plugin/types/` is written by Claude Code on load and is not in git.

## License

MIT
