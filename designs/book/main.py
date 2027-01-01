#!/usr/bin/env python3
# Devboard page "Architecture/Self-compact/Main diagram": each part shows only what it promises. The hard parts are on the other pages
# redraw: ~/.agents/skills/excalidraw-skill/scripts/redraw.sh designs/book/main.py "Architecture/Self-compact/Main diagram"
import sys
from pathlib import Path
sys.path.insert(0, str(Path.home() / '.agents/skills/excalidraw-skill/scripts'))
from board import arrow, choices, done, mark, promises, shape, table, text, top

here = 'Architecture/Self-compact/Main diagram'
T = top(here, 'self-compact: a long agent chat folds, and keeps its user\'s words', 'A chat has a size limit, so old turns become a summary: a fold. This plugin decides when, and what stays. Each part shows only what it promises.',
 ('It must', '1. let the model fold when its work is done\n2. fold between turns past a limit\n3. carry what the user asked, word for word\n4. keep the text that a fold drops\n5. find a detail again, in this chat or another'),
 ('It must hold', '- the ledger takes only words the user typed\n- a rule closes only with the user\'s own words\n- a lazy summary cannot lose an entry\n- old DONE lines are copied, never rewritten\n- if we break, the host folds without us'),
 ('Entities', 'Fold       old turns out, one recap in\nLedger     the user\'s asks, rules, decisions\nRecap      the one text that a fold leaves\nPart       what an earlier fold did: its DONE\nPart file  the full text that a fold dropped'),
 ('Load, Dec 20 to 31', '25 chats, 571 folds, 188 in one chat\na fold: 17 s median, 95% within 36 s\nthe largest ledger: 1,459 tokens of 3,000\n485 MB of part files. Nothing deletes them')) + 60

shape('mac', 'zone', 0, T, 'One chat in its host, the agent program: Claude Code or pi', width=2130, height=880)
shape('out', 'zone', 2230, T, 'Outside', width=420, height=880)
W = T + 90
text(50, W - 20, 'Who starts a fold, of 571', 24); mark('B', 400, W - 30)
for i, (k, s, n, d) in enumerate([('mo', 'agent', 'the model', '11%  its work is done,\n     so it calls a tool'), ('ga', 'gate', 'our gate', '23%  a turn ends past\n     $hard=220k tokens'), ('he', 'user', 'the user', '5%   types /compact'), ('ho', 'window', 'the host', '61%  a turn runs on, up\n     to about 250k')]):
    y = W + 50 + i * 190
    shape(k, s, 400, y, n, **(dict(width=130, height=90) if s == 'window' else {})); text(50, y + 24, d, 18)
mark('C', 540, W + 680)
end = promises('fold', 680, W + 20, 'A fold', 'the same steps on both hosts', [
 ('sum', 'summary', 'the old turns, and the ledger', 'NOW, DONE, and changes to the ledger'),
 ('fil', 'part file', 'the turns that go', 'their full text is on the disk'),
 ('led', 'ledger', 'changes that a model wrote', 'each quote is checked, not each "done"'),
 ('rec', 'recap', 'ledger, summary, up to 8 earlier folds', 'one text. The next turn starts from it')], w=1090, a=210, b=620)
mark('A', 1760, W + 252)
arrow('mo', 'fold'); arrow('ga', 'fold'); arrow('he', 'fold'); arrow('ho', 'fold')
shape('files', 'folder', 1880, W + 240, 'part files', width=180, height=120); arrow('fil', 'files'); text(1850, W + 380, 'A folder for each\nchat, a file for\neach fold.', 18)
shape('tr', 'notebook', 740, end + 90, 'the transcript'); text(700, end + 245, 'The host writes every\nturn here. A fold does\nnot touch it.', 18)
r = promises('rc', 1130, end + 60, 'Recall', 'a tool of the model', [('se', 'search', 'some words', 'the closest texts, of any chat')], w=870, a=170, b=440)
arrow('tr', 'rc')
shape('ai', 'cloud', 2320, W + 80, 'a model'); arrow('sum', 'ai'); text(2280, W + 230, 'Reads the turns that go.\nAsked for 500 words at\nmost. In pi, the median fold:\n71,000 tokens in, 1,900 out.', 18)

X = 2750
text(X, T + 10, 'Two hosts, one set of rules', 28); mark('D', X + 470, T - 2)
t = table(X, T + 80, [230, 360, 340], [
 ('the summary', 'the call of the host. We\nadd to its instructions', 'our own call, our prompt'),
 ('the recap is', 'state, shown last in the\nsystem prompt', 'the summary that pi keeps'),
 ('the ledger is', 'state of the plugin', 'data on that same entry'),
 ('a fork of the chat', 'takes both along', 'reads its own branch'),
 ('stays as it was', 'a tenth of the chat. With\nthe summary, 8k tokens', 'what pi keeps'),
 ('a crash half-way', 'all of it or nothing', 'all of it or nothing')], ('', 'Claude Code', 'pi'))
text(X, t + 40, 'The rules are plain functions with no host in them.\nClaude Code calls them from one file, pi from two.', 20)

y = T + 940
text(0, y, 'Choices', 32)
choices(y + 70, [
 ('Who carries the user\'s words from fold to fold?', 'code. The model sends only changes: add a quote, close an id', 'a lazy summary loses nothing. Before Dec 9, a chat with 231 folds had lost all its rules', 'a new rule that the model does not list is lost, and nothing sees it', ['keep all that was typed: no rule is lost, for about 5,000 tokens in a chat of 50 folds. But nothing says what is closed, and one long paste was 23,000', 'the model copies the list each time: one day it does not', 'write them to CLAUDE.md: the rules of one chat reach all others'], 'I read 20 folds beside what I typed, and 2 lost a rule. Then keep the short prompts whole, beside the ledger', False),
 ('Who decides that it is time?', 'the model with a tool, and a limit for when it forgets', 'a fold between two tasks loses the least', 'the model does it for 1 fold in 10', ['a limit alone: it cuts a task in the middle', 'when the chat is idle: a fold made it idle again, for ever'], 'the tool is hardly used. True now: see "Weak today" in Tables', True),
 ('May our limit cut a running turn?', 'no. Only the host does, a little higher', 'we never cut an answer in two', 'long turns run into the limit of the host: 6 folds in 10', 'look at each tool result: it cuts a running turn too', 'most folds come from the host. True now, too: the same row in Tables', True),
 ('How does pi get the same folds?', 'a second small program in this repo. It calls the same functions', 'one ledger, one recap. A fix reaches both', 'two programs to keep equal. They had drifted in three places', ['the Claude Code plugin inside pi: two owners of one chat', 'a copy in another repo: it drifts more'], 'pi gets a ledger of its own')])
done()
