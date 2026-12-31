#!/usr/bin/env python3
# Devboard page "Architecture/Self-compact/Tables": states, settings, code, failures, choices, weak spots, answers. Look things up here
# redraw: ~/.agents/skills/excalidraw-skill/scripts/redraw.sh designs/book/tables.py "Architecture/Self-compact/Tables"
import sys
from pathlib import Path
sys.path.insert(0, str(Path.home() / '.agents/skills/excalidraw-skill/scripts'))
from board import answers, choices, done, head, table, top

here = 'Architecture/Self-compact/Tables'
top(here, 'self-compact: tables', 'To look things up. The pictures are on the other pages.')

Y = 150
head(Y, 'States')
a = table(0, Y + 70, [250, 250, 700], [
 ('a wish to fold', 'pending', 'the tool said yes'),
 ('pending', 'folds', 'the same turn ends with an answer'),
 ('pending', 'gone', 'the turn failed or was stopped, or a new prompt came'),
 ('an entry', 'open', 'its quote is in the user\'s words'),
 ('open', 'closed', 'a line with its id. A rule, a decision: the user\'s words too'),
 ('open', 'dropped', 'over the cap. Never a rule')], ('from', 'to', 'when'))
b = table(1340, Y + 70, [330, 250, 700], [
 ('a fold\'s DONE lines', 'this fold', 'the model just wrote them'),
 ('this fold', 'earlier fold', 'the next fold copies them'),
 ('earlier fold', 'only a file', 'more than 8 of them, or 6,000 tokens'),
 ('a notice after closed work', 'held', 'Claude Code says: a background command passed.\nIt would wake the model for nothing'),
 ('held', 'told', 'with the next prompt, or a notice that wakes the model')], ('from', 'to', 'when'))

Y = max(a, b) + 60
head(Y, 'Settings', 'The right side is fixed in the code.')
a = table(0, Y + 100, [330, 270, 620], [
 ('hardGateTokens', '215k, here 220k', 'Past this a turn end folds. 0: never'),
 ('floorTokens', '75k', 'Under this the tool says no'),
 ('remindAfter', 'git push', 'After it, one line asks: is the work closed?'),
 ('summaryModel', 'the chat\'s own', 'pi: the model that writes the recap'),
 ('ladder', 'on', 'Keep earlier folds and files. Else only the last recap'),
 ('partsDir', 'home folder', 'pi: where part files go. Else COMPACT_PARTS_DIR')], ('name', 'default', 'what it does'))
b = table(1340, Y + 100, [480, 250, 560], [
 ('the gate, of the window', '90%', 'So a small model has a gate too'),
 ('the ledger', '3,000 tokens', 'Half of it is for asks and decisions'),
 ('earlier folds', '8, 6,000 tokens', 'Then the older half goes'),
 ('what stays, and the summary', '8,000 tokens', 'Claude Code. What stays: a tenth of the chat'),
 ('a recap call in pi', '5 min', 'Then pi writes its own summary'),
 ('Recall', '90 s, 8 hits', 'of 600 letters each. More with "limit"'),
 ('a token', '3.5 letters', 'Our guess. The gate uses the real count')], ('fixed', 'now', ''))

Y = max(a, b) + 60
head(Y, 'Code, and tools')
a = table(0, Y + 70, [430, 780], [
 ('hooks/when-done.ts', 'The gates, the tool\'s text, what starts after a fold'),
 ('hooks/ledger.ts', 'The ledger: read changes, check, apply, show'),
 ('hooks/ladder.ts', 'The recap, the earlier folds, their cap'),
 ('hooks/recall.mjs, soft.mjs', 'The search, also from a shell. The ranking'),
 ('hooks/register.tsx', 'Claude Code: every hook'),
 ('pi/main.ts, pi/fold.ts', 'pi: every hook, and its prompt'),
 ('pi/index.ts', 'Loads new code at the next turn, with no restart')], ('file', 'what it holds'))
b = table(1340, Y + 70, [500, 780], [
 ('CompactWhenDone(why, keep, next)', 'Fold at the end of this turn'),
 ('Recall(words)', 'The texts, calls and results closest to the words'),
 ('Recall(around: id)', 'One turn in full, and 2 on each side'),
 ('folds.jsonl', 'A line for each fold: when, why, how large, which file'),
 ('node pi/live.mjs', '8 checks in a real pi. About 20 small calls')], ('tool', 'what it does'))

Y = max(a, b) + 60
head(Y, 'When something fails')
a = table(0, Y + 70, [430, 780], [
 ('The summary call, Claude Code', 'No fold. Past the gate, the next turn end tries again'),
 ('The summary call, pi', 'pi writes its own, with no ledger in it. Our next fold takes\nthe ledger from our last one, so it is back'),
 ('A summary with no ledger lines', 'Every entry stays'),
 ('The part file', 'The fold goes on, and says "not saved"')], ('what', 'then'))
b = table(1340, Y + 70, [430, 850], [
 ('The state cannot be read', 'We step aside, and save nothing over it'),
 ('The host changes its format', 'We step aside. The old recap stays in the prompt'),
 ('New code does not load, pi', 'The old code goes on, and a warning shows'),
 ('Recall throws', 'An error text. The chat goes on')], ('what', 'then'))

Y = max(a, b) + 60
head(Y, 'More choices')
a = choices(Y + 70, [
 ('Where does the recap live in Claude Code?', 'in plugin state, shown as the last part of the system prompt', 'it is no message, so the next fold cannot summarize it', 'we must paste it into the instructions of each fold', 'a message at the top, as before: it was folded with the rest', 'the host can keep data with a fold, as pi does', True),
 ('Who makes the summary call?', 'Claude Code: the host. pi: we do', 'no second call in the one, a cheap model possible in the other', 'the prompt is there twice. We strip the words that Claude Code puts around it', 'our own call in both: a second call in Claude Code', 'an update leaves such words in a recap', True),
 ('A fold failed. Does "next" still start?', 'yes, and the prompt says that it failed. Not when the user stopped it', 'the user asked for that work, and nothing else would wake the model', 'that work starts in a chat that is still full', 'wait for the user: a night can pass', 'the same fold fails again and again', True),
 ('How does Recall read in Claude Code?', 'a small node process that streams the file', 'a plugin may read 4 MB at a time. This reads it all', 'it needs node, and a process for each search', 'reads in pieces through the plugin: slow', 'the host can stream a file')])

Y = a
head(Y, 'Weak today', 'What I would work on next.')
a = table(0, Y + 100, [650, 1500], [
 ('6 folds in 10 come from the host, in the middle of work', 'A run that goes on for hours ends no turn, so our gate never looks. Past the gate, one line on a tool result could say:\nfinish this step, then call the tool with "next". Then the model picks the place'),
 ('A new rule that is not listed is lost', 'The check looks only at what the model wrote. What I typed is 5,000 tokens in a chat of 50 folds, so the short\nprompts could stay whole beside the ledger. This is the next thing to build'),
 ('The kind of an entry is a guess', 'An ask that is filed as a rule stays for ever. Nothing compares the two'),
 ('A wrong quote can close a rule', 'Code asks for words of the user, not for the right ones. It could ask for words that are newer than the rule'),
 ('Two prompts for one job', 'The text for Claude Code and the one for pi are apart, and only people keep them equal'),
 ('Part files stay for ever', '485 MB in 11 days. The transcript has the same text. A file older than a month could go'),
 ('Words of the host, known by heart', 'What counts as typed in Claude Code is a list of openings. A new kind of notice would pass as the user\'s words')], ('what', 'why it matters'))

answers(a + 60,
 ('Gates, ledger, Recall', [
  ('The chat is ten times larger', 'Recall. It reads everything, so past about 25 GB it stops at 90 s. It reads subagents last, so those are missed first. When the chat file alone is that large, its newest turns are missed too, for it reads from the start. It says so. I would read from the end. A fold hardly grows: asks, decisions, earlier folds and what stays all have a limit. Only rules have none.'),
  ('The model is down, the chat is full', 'Nothing that is saved. In Claude Code the fold fails, and ledger and recap are as they were. In pi its own summary is tried, by default on the same model, so that fails too. The user must wait until the model is back, or pick another one.'),
  ('Why not let the model write the ledger?', 'It did, before. Each fold had to copy the whole list, and one day a model wrote "all rules in the earlier recap still stand" in place of the rules. A change that is not sent now means "as before".')]))
done()
