#!/usr/bin/env python3
# Devboard page "Architecture/Self-compact/Gates, ledger, Recall": when a fold may run, how the user's words are kept, what a recap holds, how a detail is found
# redraw: ~/.agents/skills/excalidraw-skill/scripts/redraw.sh designs/book/gates_ledger_recall.py "Architecture/Self-compact/Gates, ledger, Recall"
import sys
from pathlib import Path
sys.path.insert(0, str(Path.home() / '.agents/skills/excalidraw-skill/scripts'))
from board import arrow, box, choice, done, dot, edges, entity, gate, head, mark, patterns, shape, table, text, top

here = 'Architecture/Self-compact/Gates, ledger, Recall'
top(here, 'self-compact: gates, ledger, Recall', '$name=5 is a setting, with its value now. A plain number is fixed. A black dot is a pattern, listed at the end.')

# 1. when
Y = 150
head(Y, '1. When: the tool only makes a note, the end of the turn folds', 'A fold in the middle of an answer would cut the answer off. And a fold ends no turn, so it can never start another fold.')
A = Y + 150
shape('m', 'agent', 20, A + 20, 'the model')
gate('fl', 380, A + 60, 'may it ask?', '1. it is no subagent\n2. tokens >= $floor=75k', 18); arrow('m', 'fl', 'work done')
r1, b1 = box('pe', 590, A - 20, 'pending', 'turn    the id of this turn (pi: none)\nwhy     what is closed\nkeep    what the recap must have\nnext    the work after the fold', width=370, height=190); dot(1, r1 - 30, A - 44); arrow('fl', 'pe', 'yes')
shape('te', 'event', 1100, A + 20, 'the turn ends'); arrow('pe', 'te')
gate('de', 1460, A + 60, 'fold now?', '1. the turn ended with an answer: no\n   error, and nobody stopped it\n2. pending is from this turn: yes\n3. else tokens >= gate: yes', 18); arrow('te', 'de')
r2, b2 = box('fo', 1720, A - 20, 'fold', 'cause = done | done+next | gate\nfold, and write the cause down\nif next: start one turn with it\n  also after a failed fold\n  not when the user stopped it', width=410); arrow('de', 'fo', 'yes')
text(0, A + 230, 'A no gives the model a line: "under\nthe floor. Go on with: next".', 18)
text(590, A + 200, 'gate  = min($hard=220k, 90% of the window)\nfloor = min($floor=75k, gate)\nA new prompt clears pending: an old wish\nnever folds a new task.', 18)
ya = choice('A', 2260, A - 20, 'Fold at once, or at the end of the turn?', 'at the end. The tool ends the turn', 'the report is out, and nothing is cut', 'a crash between the two forgets the wish', 'fold inside the tool call: the answer of that call has no place to go', 'a wish is lost in practice', True); mark('A', 566, A - 44)

# 2. the ledger
Y = max(b2, A + 330, ya) + 70
head(Y, '2. The ledger: a model writes the change, code checks it', 'People change their mind in half a sentence. The model decides what matters, and code decides what is true.')
B = Y + 150
entity('le', -8, B - 20, 'Entry', 'id     U7, never used again', 'kind   ask, rule, decision', 'quote  the user\'s own words', width=390)
text(0, B + 130, 'The model writes lines:\n+ rule: "use pnpm, never npm"\n- U2: done in 9f8e7d6', 18)
r3, b3 = box('ap', 470, B - 20, 'apply(ledger, changes, said)', '+ kind: "quote"\n    4 letters or more, and in a text the user typed?\n        no: leave it out, count it\n    the same quote is open? skip it\n    give it the next id\n- id: why\n    an ask: close it\n    a rule or a decision: only if "why"\n        quotes other words of the user, any\nover 3,000 tokens: drop the oldest decisions, then\n    asks, but leave them half of the cap', width=560); dot(2, r3 - 30, B - 44); arrow('le', 'ap'); mark('B', 446, B - 44)
text(1130, B - 20, 'What counts as typed', 24)
t1 = table(1130, B + 26, [470, 540], [
 ('pi', 'what came in at the prompt, saved raw'),
 ('Claude Code', 'a user message since the last fold, less these:'),
 ('a tool result, a skill, a notice', 'no'),
 ('from another session, or the task list', 'no'),
 ('our own "go on with ..." prompt', 'no. It holds words of the model')], ('text', 'does it count?'))
text(1130, t1 + 24, 'Holes that this page found', 24)
text(1130, t1 + 66, 'Until 0.94.0 any "- U7: ..." closed a rule. Our own "go on" prompt\ncounted as typed, so the model could make a rule. And rules over\nthe cap pushed out every open ask. Of 15 rules and decisions that\nwere closed until then, 14 did quote the user.\nUntil 0.95.0 a prompt that waited in line in pi did not clear the wish.\nA fold in pi did not see what was open at the fold before. And after\nclosed work, a command that passed could leave the model waiting.\nUntil 0.95.1 a message that peers brings counted as typed by the user.\nUntil 0.95.2 ledger and recap were two writes in Claude Code: a crash\nbetween them left a new ledger beside an old recap.', 18)
yb = choice('B', 2260, B - 20, 'What does code check, and what is trust?', 'that the user said the words. Not what they mean', 'a made-up rule cannot get in, and none closes without words of the user', 'any words of the user close a rule: "fix the test" would do. A wrong kind passes', ['a second model reads the first one: twice the cost, the same mistakes', 'the user confirms each rule: a question at each fold'], 'an entry was closed by words that did not mean it', True)

# 3. the recap
Y = max(b3, t1 + 285, yb) + 70
head(Y, '3. The recap: what the next turn starts from', 'A summary of a summary turns words into other words. So old DONE lines are copied, or they go. Only NOW is written anew.')
C = Y + 150
r4, b4 = box('rc', 0, C - 20, 'the recap, from top to bottom', 'USER LEDGER    code writes it\nNOW            the model: the open task, the next step\nDONE           the model: one line for each piece of work\n  - closed U2  code: what left the ledger, and why\nThis fold:     the name of its part file\nEarlier folds  their DONE, word for word', width=660); dot(3, r4 - 30, C - 44); mark('C', -24, C - 44)
r5, b5 = box('ca', 800, C - 20, 'cap(earlier folds)', 'while more than 8, or over 6,000 tokens:\n    the older half leaves the recap\ntheir files stay. The recap names the folder', width=500); arrow('ca', 'rc')
r6, b6 = box('ta', 1420, C - 20, 'what stays as it was, Claude Code', 'room = min(8,000 - the new summary,\n           a tenth of the chat)\nfrom the end back, as far as room goes,\n    to a user message with text', width=520); dot(4, 1430, b5 + 34)
text(800, b5 + 44, 'A fold dies in the middle, or meets a new shape', 24)
t2 = table(800, b5 + 90, [440, 640], [
 ('before the summary is back', 'nothing is written. The chat is as it was'),
 ('after the part file', 'a file that no recap names. It does no harm'),
 ('in the write of the new state', 'all of it or nothing: ledger and recap are one write'),
 ('you type during a fold', 'the host holds your prompt until the fold ends.\npi sends it first, and "next" after it'),
 ('the host changed its format', 'we step aside, and its own fold stands')], ('when', 'what is left'))
yc = choice('C', 2260, C - 20, 'How are the older folds kept?', 'their DONE lines, frozen. Over the limit the older half goes at once', 'no word ever changes, and each file can be read', 'half of the memory leaves in one step', ['a summary of the summaries: words drift', 'keep them all: 188 folds in one chat'], 'Recall is asked mostly for the part that left', True)

# 4. recall
Y = max(b4, t2, b6, yc) + 70
head(Y, '4. Recall: one detail out of gigabytes', 'A recap is an index. An exact command or an error text is in the transcript, and pictures make that file huge.')
D = Y + 150
S = [('r1', 'read', '16 MB at a time,\nwhole lines'), ('r2', 'index', 'each text, in pieces, into\na temporary SQLite table'), ('r3', 'spell', 'a rare word also looks\nfor words close to it'), ('r4', 'rank', 'rare words count more,\nand so do my own'), ('r5', 'answer', 'best first, 8 hits. What is\nin view is one short line')]
for i, (k, t, d) in enumerate(S):
    x = i * 420; box(k, x, D, t, d, width=335, height=135)
    if i: arrow(S[i - 1][0], k)
    if k == 'r2': dot(5, x + 305, D - 24)
text(0, D + 165, 'It stops after 90 s: it answers with what it has, and it says what it did not read. First the chat from its start, then large results, then subagents, newest first.\nMeasured: 300 MB in 2 to 4 s, 1.5 GB in 9 s. Over 3 GB there is no index: raw bytes, and only a line with all the words is parsed. 12.6 GB took 39 s.', 20); mark('D', -24, D - 24)
yd = choice('D', 2260, D - 20, 'Keep an index, or make one each time?', 'make it for one search, then drop it', 'nothing to store or to repair', 'each search costs the size of the chat', 'an index kept for each chat: one more thing to keep right', 'a search takes over 10 s in daily use', True)

Y = max(D + 250, yd) + 60
head(Y, '5. Patterns')
P = [('Deferred action', 'The tool makes a note, and a safe moment does the work.\nThe turn id tells an old note from a new one.', 'decide, hooks/when-done.ts'),
 ('Send the change, not the state', 'The unsafe writer sends small changes. The safe one holds\nthe state, so what is not named cannot be lost.', 'apply, hooks/ledger.ts'),
 ('Claim check', 'The recap holds a name, the file holds the text.', 'recap, hooks/ladder.ts'),
 ('Fail open', 'A shape we do not know, or an error of ours: the host\'s\nown fold stands. A full chat is worse than a plain fold.', 'plan, hooks/register.tsx'),
 ('Filter before you parse', 'For a huge chat, a test on raw bytes throws most lines\naway. Only what can match becomes text, and then JSON.', 'exact, hooks/recall.mjs')]
Y = patterns(Y + 80, P) + 20
head(Y, '6. Edge case breakdown')
edges(Y + 80, [
 ('The chat is ten times larger. What breaks first?',
  'Recall. Past 3 GB it goes back to an exact scan: every word must match, and a typo finds nothing. Later it stops at 90 s: one chat of 6.4 GB took 63 s, one of 12.6 GB took 39 s. It reads subagents last, so those are missed first. When the chat file alone is that large, its newest turns are missed too, for it reads from the start. It says so. I would keep an index on the disk, and read from the end. A fold hardly grows: asks, decisions, earlier folds and what stays all have a limit. Only rules have none.'),
 ('The model is down when the chat is full. What is lost?',
  'Nothing that is saved. In Claude Code the fold fails, and ledger and recap are as they were. In pi its own summary is tried, by default on the same model, so that fails too. The user must wait until the model is back, or pick another one.'),
 ('Why does the model not simply write the new ledger?',
  'It did, before. Each fold had to copy the whole list, and one day a model wrote "all rules in the earlier recap still stand" in place of the rules. A change that is not sent now means "as before".'),
 ('In pi, the model calls Recall with the pattern "(\\w+\\s?)+$". The chat holds a long word with "!" after it. Does the 90 s limit stop it?',
  'No. The limit is checked between two reads of the file, and JavaScript cannot stop a pattern in the middle of a text. A text of 28 letters took 3.7 s with this pattern, and each letter more doubles the time. In pi the search runs in pi\'s own process, so the screen and the keys freeze until it ends, or until I kill pi. In Claude Code the search is a separate process, and the host kills it after 120 s.\nFix: Run a pattern search in a worker thread or a child process in pi too, and end it when the time is over.'),
 ('The ledger holds my rule "never push to main". Later I type only "push to main". Does the next fold close the rule?',
  'No. A rule closes only with words of mine that are not part of the rule itself. "push to main" stands inside "never push to main", so code keeps the rule. The model may also add "push to main" as a new rule. Then both stand in the ledger, and they say opposite things. One more word helps: "from now on push to main" does close it, when the model quotes all of it. There is no command to remove an entry.\nFix: Accept a quote that is part of the rule when it is the whole message that I typed, or is in a message newer than the rule.'),
 ('Version 0.96.0 has a bug, so I go back to 0.95.1 in Claude Code. What do my chats remember?',
  'Only what they held before 0.95.2. Since then recap and ledger are saved together under the key "fold", and 0.95.1 does not know that key. It reads the two old keys, which nobody has updated since. A newer chat has no recap at all. When I update again, "fold" wins, so the folds made on 0.95.1 are ignored. No error shows either time. The full text is still in the transcript. In pi the place did not change.\nFix: Write the two old keys too for some versions, or save a version number and show a warning when an older one is found.'),
 ('I install the plugin in a chat that Claude Code has already folded by itself. Do my old rules get into the ledger?',
  'Only those that the chat still shows. The ledger starts empty. At our first fold the host\'s summary is a message in my name, and code takes its text as typed by me. So a rule in it can get in, but in the words of a model. A rule that the model made up can get in too. In pi only prompts typed after the install count. An older rule is left out, and the recap counts it as "not found".\nFix: Leave out a message that starts with "This session is being continued", a line that ladder.ts knows already.'),
 ('The model asks for a fold with "next". The host dies after the fold is saved and before "next" starts. Who goes on?',
  'Nobody. "next" lives only in the memory of the process, until the fold is over. After a restart no code looks for it. The recap does not help much: the model was told to write in NOW that the work is closed, and "next" is not in that instruction. Traces can remain: an open ask in the ledger, if the model listed it, and the cause "done+next" in folds.jsonl. So the chat waits until I type something.\nFix: Put "next" into the fold\'s instructions, so that NOW names it as the next step.'),
 ('The model lists my rule as "+ rule: never push to main", with no quote marks around my words. What does code do with that line?',
  'It drops the line and tells nobody. An add needs the exact form, with the words in double quotes on one line. A line in another form is no change, so it is not counted as "not found" either, and it is cut out of the recap with the rest of the LEDGER part. Entries that are already there are safe: a close in a wrong form closes nothing. Only the new rule is lost.\nFix: Count each line of the LEDGER part that is not "none" and does not parse, and name it in DONE, as a quote that is not found.'),
 ('A fold starts a turn with "next", and that turn asks for a fold with "next" again. Can this run all night and cost money?',
  'Yes. No code counts the rounds, and there is no cap on the cost. The only brake is the floor: under 75k tokens the tool says no, and the model goes on in the same turn. So each round must first fill the chat to 75k again. With floorTokens at 0 this brake is gone. Our own limit of 220k never starts a turn. Only a call of the model with "next" does, and its text allows that only for work that I asked for.'),
 ('I paste an API key into the chat, and then it folds. Where is the key now, and how do I get rid of it?',
  'In at least two files: the transcript of the host, and the part file of that fold. Both hold it as plain text, for no code hides secrets. Recall reads the transcript, so the model can find it again. The fold is told not to write a key only for answers that it looked up with Recall. Deleting the part file harms no later fold, but the transcript still has the key. The safe way is to cancel the key where it was made.\nFix: Replace texts that look like known kinds of keys before a part file is written, and tell every fold never to write a key.')])
done()
