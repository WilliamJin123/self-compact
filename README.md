# compaction

A Claude Code plugin that makes compaction lose less, and picks a better time to do it.

Default compaction writes a summary of the whole session. The next compaction summarizes that summary. Your rules turn into paraphrase, then vanish. It also fires in the middle of a task.

This plugin changes both:

- **What a fold keeps.** One recap: your rules word for word, the open task, the finished work. The full folded text goes to a file the model can Read or Grep.
- **When it folds.** The model compacts itself when its work is done, between tasks, not mid-edit.

## Install

At the Claude Code prompt:

```
/plugin install compaction --marketplace WilliamJin123/compaction
```

Answer `y` to add the marketplace, then pick a scope. From a shell:

```sh
claude plugin install compaction --marketplace WilliamJin123/compaction
```

No build step, no dependencies, no permission rule to add.

## What a recap looks like

```
RULES:
- "never push without running the tests"
- "use pnpm, not npm"
NOW:
- Fixing the flaky login test. Next: run it 3 times under load.
DONE:
- a1b2c3d: retry on 429 in the API client (src/api.ts)
[This fold: ~/.claude/compact-parts/<session>/2026-12-08T14-02-11.md]
[Earlier folds, oldest first]
[Fold]
DONE:
- 9f8e7d6: login page, dark mode
```

- `RULES`: each standing rule you typed, in your words. A rule you reversed drops out.
- `NOW`: the open task and its next step.
- `DONE`: the work of this fold, with commits and paths, and the file that holds its full text.
- Earlier folds keep their `DONE` lines word for word. No summary is summarized again.

The recap sits at the end of the system prompt, not in a message, so it survives a resume or a fork. The newest messages after it stay word for word, as far as an 8k budget allows.

## When it folds

- **CompactWhenDone.** A tool the model calls when a task is closed: checked, committed, reported. The fold runs as the turn ends. Under the floor (100k tokens) it refuses.
- **Reminder.** A successful `git push` over the floor gets one line on its result: call CompactWhenDone if this closed the work. The model decides.
- **Hard gate.** A turn that ends at 210k tokens or more folds. Never mid-turn, never after an aborted turn.
- **Built-in autocompact** stays as the mid-turn backstop. Set it above the gate, for example `"autoCompactWindow": 273000` in settings.

## How it works

It is about 550 lines of hooks, no model calls of its own:

- `session.compact` adds the recap rules to the summarizer's instructions, then reshapes its output: the recap, the earlier folds and the verbatim tail.
- `prompt.compose` puts the recap at the end of the system prompt, after the cache boundary.
- `turn.complete` is the one place a fold starts, so a fold can never trigger another.
- After a fold, Claude Code attaches again each file read before it. The plugin swaps each for one line that names the file. Files you @-mentioned keep their text.

## Settings

| Setting | Default | Does |
|---|---|---|
| `hardGateTokens` | 210000 | Fold between turns at this many tokens. `0` turns the gate off. |
| `floorTokens` | 100000 | Under this, CompactWhenDone refuses. |
| `remindAfter` | `\bgit\s+(-C\s+\S+\s+)?push\b` | A regex over Bash commands that gets the reminder. Add your own (`gh pr merge`, a deploy). Empty: off. |

| Variable | Default | Does |
|---|---|---|
| `COMPACT_LADDER` | on | `off` keeps only this fold's recap: no earlier folds, no files, no file notes. |
| `COMPACT_PARTS_DIR` | `~/.claude/compact-parts` | Where the folded text goes. One folder per session, one file per fold. |

A file that cannot be written never stops a compaction; the recap then names no file.

To stop the model from calling the tool, add a deny rule: `mcp__compaction__CompactWhenDone`.

## Develop

```sh
claude --plugin-dir .
claude plugin test .
```

`.claude-plugin/types/` is written by Claude Code on load and is not in git.

## License

MIT
