import assert from "node:assert/strict";
import { test } from "node:test";
import { causeOf, isState, plain, promptFor, shapeFold } from "./fold.ts";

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
		output: "LEDGER:\n- U1: the user said use npm now\nNOW:\nx\nDONE:\n- c3\nEND",
		prior: two.state,
		said: [],
		by: "done",
	});
	assert.doesNotMatch(three.text, /\[U1\] "use pnpm/);
	assert.match(three.text, /closed \[U1\] rule "use pnpm, never npm": the user said use npm now/);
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
	});
	assert.match(p, /\[U1\] rule: "use pnpm, never npm"/);
	assert.match(p, /Earlier folds' DONE lines \(saved already, never copy\):\nDONE:\n- a1b2c3d/);
	assert.match(p, /Why this fold: test/);
	assert.match(p, /The user asked for this fold with: focus on the API/);
	assert.match(p, /<conversation>\n\[User\]: hi\n<\/conversation>$/);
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
