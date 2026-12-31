import assert from "node:assert/strict";
import { test } from "node:test";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { around, recall } from "../hooks/recall.mjs";
import { keepAnswers } from "../hooks/recall-tool.ts";
import { causeOf, isState, plain, promptFor, recallText, shapeFold } from "./fold.ts";

const OUT = `LEDGER:
+ rule: "use pnpm, never npm"
+ ask: "made up words"
NOW:
login test, next: run it 3 times
DONE:
- a1b2c3d retry on 429 (src/api.ts)
END`;

test("a first fold: the ledger takes only quotes the user typed, DONE becomes this fold's part", () => {
	const s = shapeFold({ output: OUT, said: ["ok: use pnpm, never npm"], file: "/p/1.md", folder: "/p", by: "done" });
	assert.match(s.text, /^\[Recap of this session before this point/);
	assert.match(s.text, /- \[U1\] "use pnpm, never npm"/);
	assert.doesNotMatch(s.text, /made up words/);
	assert.match(s.text, /1 quote\(s\) not found/);
	assert.match(s.text, /\[This fold: \/p\/1\.md\]/);
	assert.doesNotMatch(s.text, /^END$/m);
	assert.deepEqual(s.state.ledger.entries, [{ id: "U1", kind: "rule", quote: "use pnpm, never npm" }]);
	assert.equal(s.state.parts.length, 1);
	assert.match(s.state.parts[0]?.done ?? "", /^DONE:\n- a1b2c3d retry on 429/);
	assert.ok(isState(s.state));
});

test("a later fold carries the ledger, closes by id, and shows earlier DONE lines word for word", () => {
	const one = shapeFold({ output: OUT, said: ["use pnpm, never npm"], file: "/p/1.md", folder: "/p", by: "done" });
	const two = shapeFold({
		output: `LEDGER:\n+ decision: "go with the virtual list"\nNOW:\nnone\nDONE:\n- b2 virtual list\nEND`,
		prior: one.state,
		said: ["go with the virtual list"],
		file: "/p/2.md",
		folder: "/p",
		by: "gate",
	});
	assert.match(two.text, /Rules:\n- \[U1\] "use pnpm, never npm"/);
	assert.match(two.text, /Decisions:\n- \[U2\] "go with the virtual list"/);
	assert.match(two.text, /\[Earlier folds, oldest first\]\n\[Fold\]\nDONE:\n- a1b2c3d retry on 429/);
	assert.equal(two.state.parts.length, 2);
	const three = shapeFold({
		output: 'LEDGER:\n- U1: the user said "use npm now"\nNOW:\nx\nDONE:\n- c3\nEND',
		prior: two.state,
		said: ["use npm now"],
		by: "done",
	});
	assert.doesNotMatch(three.text, /\[U1\] "use pnpm/);
	assert.match(three.text, /closed \[U1\] rule "use pnpm, never npm": the user said "use npm now"/);
	// the note stays in the recaps after it
	const four = shapeFold({ output: "NOW:\nx\nDONE:\n- d4\nEND", prior: three.state, said: [], by: "done" });
	assert.match(four.text, /\[Fold\]\nDONE:\n- c3\n- closed \[U1\] rule/);
});

test("a lazy summary without a LEDGER drops nothing", () => {
	const one = shapeFold({ output: OUT, said: ["use pnpm, never npm"], by: "done" });
	const two = shapeFold({ output: "NOW:\nx\nDONE:\n- y\nEND", prior: one.state, said: [], by: "done" });
	assert.deepEqual(two.state.ledger, one.state.ledger);
});

test("the prompt names the ledger, earlier DONE, the why and the user's /compact words", () => {
	const one = shapeFold({ output: OUT, said: ["use pnpm, never npm"], by: "done" });
	const p = promptFor({
		conversation: "[User]: hi",
		ledger: one.state.ledger,
		parts: one.state.parts,
		why: "Why this fold: test",
		asked: "focus on the API",
		searches: keepAnswers([{ words: "jira comment" }]),
	});
	assert.match(p, /search its own older text \(Recall\) for:\n- jira comment\n/);
	assert.match(p, /\[U1\] rule: "use pnpm, never npm"/);
	assert.match(p, /Earlier folds' DONE lines \(saved already, never copy\):\nDONE:\n- a1b2c3d/);
	assert.match(p, /Why this fold: test/);
	assert.match(p, /The user asked for this fold with: focus on the API/);
	assert.match(p, /<conversation>\n\[User\]: hi\n<\/conversation>$/);
	assert.doesNotMatch(p, /last fold/);
});

test("the next fold gets what was open at the last one, and the whole of a summary pi wrote", () => {
	const one = shapeFold({ output: OUT, said: ["use pnpm, never npm"], file: "/p/1.md", folder: "/p", by: "done" });
	const at = { conversation: "[User]: hi", ledger: one.state.ledger, parts: one.state.parts };
	const p = promptFor({ ...at, last: one.text });
	assert.match(p, /<last-now>\nlogin test, next: run it 3 times\n<\/last-now>/);
	assert.equal(p.split("a1b2c3d").length, 2); // DONE only in the list of the earlier folds
	assert.match(promptFor({ ...at, last: "## Goal\nship the API" }), /<summary>\n## Goal\nship the API\n<\/summary>/);
});

test("part files keep tool calls and whole tool results", () => {
	const long = "x".repeat(5000);
	const t = plain([
		{ role: "user", content: "look" },
		{ role: "assistant", content: [{ type: "text", text: "ok" }, { type: "toolCall", name: "bash", arguments: { command: "ls" } }] },
		{ role: "toolResult", toolName: "bash", content: [{ type: "text", text: long }] },
	]);
	assert.match(t, /## assistant\nok\n\[tool bash\] \{"command":"ls"\}/);
	assert.ok(t.includes(long));
});

test("the cause: our own folds by name, pi's by its reason", () => {
	assert.deepEqual(
		[causeOf("manual", "done"), causeOf("manual"), causeOf("threshold"), causeOf("overflow"), causeOf("manual", "gate")],
		["done", "user", "threshold", "overflow", "gate"],
	);
});

test("Recall reads a pi session: folds, recaps, notices, subagents, what is in view; its own calls are skipped", async () => {
	const dir = mkdtempSync(join(tmpdir(), "recall-pi-"));
	const file = join(dir, "2026_s1.jsonl");
	const msg = (id: string, message: object) => ({ type: "message", id, timestamp: `2026-12-22T10:00:0${id.slice(1)}.000Z`, message });
	const save = (f: string, l: object[]) => writeFileSync(f, `${l.map((x) => JSON.stringify(x)).join("\n")}\n`);
	let up: string | null = null;
	const linked = (l: { id: string }[]) => l.map((x) => { const y = { ...x, parentId: up }; up = x.id; return y; });
	save(file, linked([
		{ type: "session", id: "s1" },
		{ type: "custom", customType: "self-compact-said", id: "e0", data: { text: "the key is blue-7" } },
		msg("e1", { role: "user", content: [{ type: "text", text: "the key is blue-7" }] }),
		msg("e2", { role: "assistant", content: [{ type: "text", text: "ok" }, { type: "toolCall", name: "bash", arguments: { command: "echo blue-7 --file x" } }] }),
		msg("e3", { role: "toolResult", toolName: "bash", content: [{ type: "text", text: "blue-7" }] }),
		{ type: "compaction", id: "e4", timestamp: "2026-12-22T10:00:04.000Z", summary: "recap: blue-7", firstKeptEntryId: "e3" },
		msg("e5", { role: "assistant", content: [{ type: "toolCall", name: "Recall", arguments: { words: "blue-7" } }] }),
		msg("e6", { role: "toolResult", toolName: "Recall", content: [{ type: "text", text: "blue-7" }] }),
		{ type: "custom_message", id: "e7", timestamp: "2026-12-22T10:00:07.000Z", content: "job blue-7 ended" },
	]));
	mkdirSync(join(dir, "s1"));
	save(join(dir, "s1", "sub.jsonl"), [msg("e8", { role: "assistant", content: [{ type: "text", text: "saw blue-7" }] })]);
	try {
		const at = { home: "/none", session: "s1", file };
		const r = await recall({ ...at, terms: ["BLUE-7"] });
		assert.deepEqual(
			r.hits?.map((h) => `${h.source} ${h.uuid} ${h.kind} ${h.chapter}`),
			["main e1 user 0", "subagent:sub e8 assistant 0", "main e2 tool:bash 0"],
		);
		// after the compaction, the recap itself, and e3, which it kept
		assert.deepEqual(r.visible?.map((h) => h.uuid).sort(), ["e3", "e4", "e7"]);
		assert.deepEqual((await recall({ ...at, terms: ["--file", "x"] })).hits?.map((h) => h.uuid), ["e2"]);
		assert.deepEqual((await around({ ...at, uuid: "e3", n: 1 })).turns?.map((t) => t.uuid), ["e2", "e3", "e4"]);
		assert.deepEqual((await around({ ...at, uuid: "e8", source: "subagent:sub" })).turns?.map((t) => t.uuid), ["e8"]);
	} finally {
		rmSync(dir, { recursive: true });
	}
});

test("Recall's output keeps the turn asked for and cuts its neighbours", () => {
	const t = (uuid: string) => ({ uuid, blocks: [{ kind: "result", text: "x".repeat(10_000) }] });
	const out = JSON.parse(recallText({ turns: [t("a"), t("b")] }, "b"));
	assert.ok(out.turns[0].blocks[0].text.length < 2_100);
	assert.equal(out.turns[1].blocks[0].text.length, 10_000);
	assert.ok(recallText({ hits: "y".repeat(90_000) }).length < 50_100);
});
