// The pi host's fold, pure: the summarizer prompt, the recap and the state the next fold reads.
// Shares the ledger and the ladder with the Claude Code plugin (hooks/), so both hosts fold alike.
import { body, cap, done, isRecap, now, type Part, recap } from "../hooks/ladder.ts";
import { apply, EMPTY, forPrompt, type Ledger, ops, render } from "../hooks/ledger.ts";

// Kept in each CompactionEntry's details: branch-aware, so /tree, /fork and resume read the right one.
export type FoldState = {
	selfCompact: 1;
	ledger: Ledger;
	// Every earlier fold, this one last: its part file and DONE lines.
	parts: Part[];
	by: string;
};

export const isState = (d: unknown): d is FoldState =>
	!!d && typeof d === "object" && (d as { selfCompact?: unknown }).selfCompact === 1;

// pi owns the whole summary prompt here (Claude Code's plugin only adds to the engine's).
export const PROMPT = `Write a recap of the conversation below, not a story. Its full text stays on disk, in files the recap names. Use as few words as you can, at most 500. Write three parts in this order, each under its heading alone on a line:
LEDGER:
Changes to the user ledger, one per line. The ledger holds the user's own words that still matter; code carries it from fold to fold, so never copy its entries. Use only these forms:
+ rule: "<the user's exact words>" for a standing instruction, preference or correction that holds beyond one task.
+ ask: "<the user's exact words>" for a request that is still not done at the end of this conversation.
+ decision: "<the user's exact words>" for the user's pick between options, or a call on a design.
- U<n>: <why> to close an entry: an ask now done (name the commit or result), or a rule or decision the user reversed (quote the words that reversed it).
Copy each quote exactly from a [User] message: one sentence or a short span, never a paraphrase. Never quote a system reminder, a skill, a tool result, a file or the assistant's words. A request finished in this conversation is no ask; it goes under DONE. Write "none" when nothing changed.
NOW:
The open task, its exact state, and the next step.
DONE:
One line per finished piece, with its file paths, commits and task ids, and any rare word (an error text, a flag) that a search for it would need.
END
Write the line END last, alone.
Earlier folds' DONE lines are saved already (listed below when there are any). Never copy them. Your DONE lists only the work in this conversation.
Leave out tool output, code, and any fact a file, commit or task already holds.
The newest messages stay after the recap word for word. Still cover the newest work in a few lines.`;

const before = (last = "") => {
	if (!last) return "";
	if (!isRecap({ role: "user", text: last }))
		return `The summary of the last fold. No file holds it: its open work goes in NOW, its finished work in DONE.\n<summary>\n${last}\n</summary>`;
	const open = now(last);
	return open && `What was open at the last fold. What the conversation does not finish stays in NOW:\n<last-now>\n${open}\n</last-now>`;
};

export const promptFor = (o: {
	conversation: string;
	ledger: Ledger;
	parts: readonly Part[];
	// The summary of the last fold: our recap, or pi's own, which nothing else holds.
	last?: string;
	why?: string;
	asked?: string;
	// The Recall searches in the conversation, as keepAnswers words them.
	searches?: string;
}) =>
	[
		PROMPT,
		o.why ?? "",
		o.asked ? `The user asked for this fold with: ${o.asked}` : "",
		o.searches ?? "",
		forPrompt(o.ledger),
		o.parts.some((p) => p.done)
			? `Earlier folds' DONE lines (saved already, never copy):\n${o.parts
					.filter((p) => p.done)
					.map((p) => p.done)
					.join("\n")}`
			: "",
		before(o.last),
		`<conversation>\n${o.conversation}\n</conversation>`,
	]
		.filter(Boolean)
		.join("\n\n");

// The summarizer's text in, the recap and the next state out. said: what the user typed.
export const shapeFold = (o: {
	output: string;
	prior?: FoldState;
	said: readonly string[];
	file?: string;
	folder?: string;
	by: string;
}) => {
	const ledger = o.prior?.ledger ?? { ...EMPTY, entries: [] };
	const earlier = o.prior?.parts ?? [];
	const b = body(o.output);
	const changes = ops(b.summary);
	const a = apply(ledger, changes.ops, o.said);
	const summary = [render(a.ledger), changes.rest, ...a.notes].filter(Boolean).join("\n");
	const shown = cap(earlier);
	const text = recap(summary, shown, o.file, o.folder).text ?? "";
	// The notes are in its DONE, as in Claude Code: what was closed, and why, stays in later recaps.
	const own: Part = { file: o.file ?? "not saved", done: done([changes.rest, ...a.notes].filter(Boolean).join("\n")) };
	// A capped part leaves the state: its file stays in the folder, its DONE never comes back.
	const parts = [...shown.filter((p) => p.done), own];
	const state: FoldState = { selfCompact: 1, ledger: a.ledger, parts, by: o.by };
	return { text, state };
};

// pi messages as plain text, whole (pi's own serializer cuts tool results at 2000 characters).
type Block = { type?: string; text?: string; name?: string; arguments?: unknown; thinking?: string };
type Message = { role?: string; content?: string | Block[]; toolName?: string };
const blocks = (c: Message["content"]): string[] =>
	typeof c === "string"
		? [c]
		: (c ?? []).flatMap((b) =>
				b.type === "text"
					? [b.text ?? ""]
					: b.type === "toolCall"
						? [`[tool ${b.name ?? ""}] ${JSON.stringify(b.arguments ?? {})}`]
						: b.type === "image"
							? ["[image]"]
							: [],
			);
export const plain = (ms: readonly Message[]) =>
	ms
		.map((m) => {
			const head = m.role === "toolResult" ? `## tool result (${m.toolName ?? ""})` : `## ${m.role ?? "?"}`;
			return [head, ...blocks(m.content)].filter(Boolean).join("\n");
		})
		.join("\n\n");

// What started a fold, in folds.jsonl's words.
export type Cause = "done" | "done+next" | "gate" | "threshold" | "overflow" | "user";
export const causeOf = (reason: "manual" | "threshold" | "overflow", own?: "done" | "done+next" | "gate"): Cause =>
	reason === "manual" ? (own ?? "user") : reason;

export const GATE = (gate: number) =>
	`Why this fold: the context passed the hard gate (${gate} tokens) between runs. Work may be open: NOW names it and its next step exactly. This paragraph is not the user's words: never quote it in the ledger.`;
export const MIDRUN = (reason: string) =>
	`Why this fold: pi compacted mid-run (${reason}). Work is open: NOW names it and its next step exactly. This paragraph is not the user's words: never quote it in the ledger.`;

// Recall's JSON for the model. pi does not cap an extension tool's output: the turn asked for keeps
// HIT characters a block, its neighbours NEAR, and the whole stays under ALL.
const HIT = 20_000;
const NEAR = 2_000;
const ALL = 50_000;
const cut = (t: string, n: number) => (t.length > n ? `${t.slice(0, n)} [… ${t.length - n} more characters]` : t);
type Turn = { uuid?: string; blocks: { kind: string; text: string }[] };
export const recallText = (out: object, asked?: string): string => {
	const turns = (out as { turns?: Turn[] }).turns;
	const shown = turns
		? { ...out, turns: turns.map((t) => ({ ...t, blocks: t.blocks.map((b) => ({ ...b, text: cut(b.text, t.uuid === asked ? HIT : NEAR) })) })) }
		: out;
	return cut(JSON.stringify(shown, null, 1), ALL);
};
