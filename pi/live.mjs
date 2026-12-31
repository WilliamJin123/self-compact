#!/usr/bin/env node
// Live checks of self-compact in pi, one fresh pi (RPC mode) per case, on a cheap model.
// Spends plan usage: about 20 small calls. Run: node pi/live.mjs [case ...] [--model provider/id]
// Each case gets its own temp folder for sessions and part files; a summary line per case at the end.
import { spawn } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

const argv = process.argv.slice(2);
const mi = argv.indexOf("--model");
const MODEL = mi >= 0 ? argv.splice(mi, 2)[1] : "claude-bridge/claude-haiku-5-5";
const only = new Set(argv);
const TIMEOUT = 240_000;

// One pi process: send commands, wait for events.
function pi(settings) {
	const dir = mkdtempSync(join(tmpdir(), "sc-live-"));
	const parts = join(dir, "parts");
	// A tiny kept tail, so a short test session has something to fold (pi refuses "session too small").
	mkdirSync(join(dir, ".pi"));
	writeFileSync(join(dir, ".pi", "settings.json"), JSON.stringify({ compaction: { keepRecentTokens: 1 } }));
	const [provider, model] = [MODEL.split("/")[0], MODEL.split("/").slice(1).join("/")];
	const child = spawn("pi", ["--mode", "rpc", "--approve", "--provider", provider, "--model", model, "--session-dir", join(dir, "sessions")], {
		cwd: dir,
		env: { ...process.env, SELF_COMPACT_SETTINGS: JSON.stringify({ partsDir: parts, ...settings }) },
		stdio: ["pipe", "pipe", "pipe"],
	});
	const events = [];
	const waiters = [];
	let buf = "";
	let err = "";
	child.stderr.on("data", (d) => (err += d));
	child.stdout.on("data", (d) => {
		buf += d;
		let i;
		while ((i = buf.indexOf("\n")) >= 0) {
			const line = buf.slice(0, i).replace(/\r$/, "");
			buf = buf.slice(i + 1);
			if (!line.trim()) continue;
			let r;
			try {
				r = JSON.parse(line);
			} catch {
				continue;
			}
			events.push(r);
			for (const w of [...waiters]) if (w.test(r)) (waiters.splice(waiters.indexOf(w), 1), w.done(r));
		}
	});
	let n = 0;
	const wait = (test, ms = TIMEOUT, from = 0) => {
		const hit = events.slice(from).find(test);
		if (hit) return Promise.resolve(hit);
		return new Promise((done, fail) => {
			const t = setTimeout(() => fail(new Error(`timeout; stderr: ${err.slice(-400)}`)), ms);
			waiters.push({ test, done: (r) => (clearTimeout(t), done(r)) });
		});
	};
	const send = (cmd) => {
		const id = `c${++n}`;
		child.stdin.write(`${JSON.stringify({ id, ...cmd })}\n`);
		return wait((r) => r.type === "response" && r.id === id);
	};
	// A prompt and the settle of its run, then any fold it starts.
	const prompt = async (message) => {
		const from = events.length;
		await send({ type: "prompt", message });
		await wait((r) => r.type === "agent_settled", TIMEOUT, from);
		return from;
	};
	const quiet = (ms) => new Promise((r) => setTimeout(r, ms));
	const close = () => {
		child.stdin.end();
		setTimeout(() => child.kill("SIGTERM"), 3000).unref();
	};
	return { dir, parts, events, wait, send, prompt, quiet, close };
}

const toolTexts = (events, name) =>
	events
		.filter((r) => r.type === "tool_execution_end" && r.toolName === name)
		.map((r) => (r.result?.content ?? []).map((c) => c.text ?? "").join("\n"));
const folds = (events) => events.filter((r) => r.type === "compaction_end" && r.result);
const foldLog = (parts) => {
	if (!existsSync(parts)) return [];
	return readdirSync(parts).flatMap((s) => {
		const f = join(parts, s, "folds.jsonl");
		return existsSync(f) ? readFileSync(f, "utf8").trim().split("\n").map((l) => JSON.parse(l)) : [];
	});
};
// After a settle, a fold of ours may still be running: wait for its end, or a quiet gap.
const settleFold = async (p, from) => {
	try {
		await p.wait((r) => r.type === "compaction_end", 120_000, from);
	} catch {}
};

const CASES = {
	async floor() {
		const p = pi({ floorTokens: 1e9 });
		try {
			const from = await p.prompt('Call the CompactWhenDone tool now with why "floor test". Then stop.');
			await p.quiet(3000);
			const t = toolTexts(p.events.slice(from), "CompactWhenDone");
			return [
				["tool ran", t.length > 0],
				["refused under the floor", t.some((x) => x.startsWith("Not compacted"))],
				["no fold", folds(p.events).length === 0],
			];
		} finally {
			p.close();
		}
	},
	async done() {
		const p = pi({ floorTokens: 0, hardGateTokens: 0 });
		try {
			await p.prompt("From now on, always end every reply with the word kestrel. Reply ok.");
			const from = await p.prompt('The work is closed. Call the CompactWhenDone tool with why "done test" and keep "remember the word kestrel". Then stop.');
			await settleFold(p, from);
			const f = folds(p.events).at(-1);
			const d = f?.result?.details;
			const log = foldLog(p.parts);
			return [
				["one fold", folds(p.events).length === 1],
				["recap shape", /^\[Recap of this session before this point/.test(f?.result?.summary ?? "")],
				["state in details", d?.selfCompact === 1],
				["ledger took the user's rule", (d?.ledger?.entries ?? []).some((e) => /kestrel/.test(e.quote))],
				["NOW says closed", /closed/i.test(f?.result?.summary ?? "")],
				["folds.jsonl by done", log.at(-1)?.by === "done"],
				["part file written", !!log.at(-1)?.file && existsSync(log.at(-1).file)],
			];
		} finally {
			p.close();
		}
	},
	async next() {
		const p = pi({ floorTokens: 0, hardGateTokens: 0 });
		try {
			const from = await p.prompt('Call the CompactWhenDone tool with why "next test" and next "reply with the single word banana". Then stop.');
			await settleFold(p, from);
			const after = p.events.findIndex((r, i) => i > from && r.type === "compaction_end");
			await p.wait((r) => r.type === "agent_settled", TIMEOUT, after + 1);
			const text = p.events
				.slice(after)
				.filter((r) => r.type === "message_end" && r.message?.role === "assistant")
				.flatMap((r) => r.message.content ?? [])
				.map((c) => c.text ?? "")
				.join(" ");
			return [
				["one fold", folds(p.events).length === 1],
				["by done+next", foldLog(p.parts).at(-1)?.by === "done+next"],
				["a run followed the fold", /banana/i.test(text)],
			];
		} finally {
			p.close();
		}
	},
	// A prompt queued while the wish is made is newer work: no fold.
	async queued() {
		const p = pi({ floorTokens: 0, hardGateTokens: 0 });
		try {
			const run = p.prompt('Call the CompactWhenDone tool with why "queued test". Then stop.');
			await p.wait((r) => r.type === "tool_execution_start" && r.toolName === "CompactWhenDone");
			await p.send({ type: "follow_up", message: "Reply with the single word plum." });
			await run;
			await p.quiet(3000);
			const said = p.events.filter((r) => r.type === "message_end" && r.message?.role === "assistant").flatMap((r) => r.message.content ?? []);
			return [
				["the wish was set", toolTexts(p.events, "CompactWhenDone").some((x) => x.startsWith("Compaction set"))],
				["the queued prompt ran", said.some((c) => /plum/i.test(c.text ?? ""))],
				["no fold starts", !p.events.some((r) => r.type === "compaction_start")],
			];
		} finally {
			p.close();
		}
	},
	async gate() {
		const p = pi({ floorTokens: 0, hardGateTokens: 1 });
		try {
			const from = await p.prompt("Reply with the single word hi.");
			await settleFold(p, from);
			const log = foldLog(p.parts);
			const s = folds(p.events).at(-1)?.result?.summary ?? "";
			return [
				["gate folded between runs", folds(p.events).length === 1],
				["by gate", log.at(-1)?.by === "gate"],
				["recap shape", /^\[Recap of this session/.test(s)],
			];
		} finally {
			p.close();
		}
	},
	async manual() {
		const p = pi({ floorTokens: 1e9, hardGateTokens: 0 });
		try {
			await p.prompt("Decision: we go with option B for the cache. Reply ok.");
			const r = await p.send({ type: "compact", customInstructions: "keep the cache decision" });
			const log = foldLog(p.parts);
			return [
				["compact ok", r.success === true],
				["by user", log.at(-1)?.by === "user"],
				["state in details", r.data?.details?.selfCompact === 1],
				["decision in ledger", (r.data?.details?.ledger?.entries ?? []).some((e) => e.kind === "decision")],
			];
		} finally {
			p.close();
		}
	},
	async ladder() {
		const p = pi({ floorTokens: 0, hardGateTokens: 0 });
		try {
			await p.prompt("Rule: never use the word maybe. Reply ok.");
			let from = await p.prompt('Write the line "step one done" and call CompactWhenDone with why "fold one". Then stop.');
			await settleFold(p, from);
			from = await p.prompt('Write the line "step two done" and call CompactWhenDone with why "fold two". Then stop.');
			await settleFold(p, from);
			const fs = folds(p.events);
			const two = fs.at(-1)?.result;
			return [
				["two folds", fs.length === 2],
				["rule carried to fold two", (two?.details?.ledger?.entries ?? []).some((e) => /maybe/.test(e.quote))],
				["earlier fold shown", /\[Earlier folds, oldest first\]/.test(two?.summary ?? "")],
				["two parts in state", (two?.details?.parts ?? []).length === 2],
			];
		} finally {
			p.close();
		}
	},
	async remind() {
		const p = pi({ floorTokens: 0, hardGateTokens: 0 });
		try {
			const from = await p.prompt('Run this bash command exactly, once: echo "git push". Then reply done. Do not call CompactWhenDone.');
			await p.quiet(2000);
			const t = toolTexts(p.events.slice(from), "bash");
			return [
				["bash ran", t.length > 0],
				["reminder on its result", t.some((x) => /call CompactWhenDone/.test(x))],
			];
		} finally {
			p.close();
		}
	},
};

const names = Object.keys(CASES).filter((n) => !only.size || only.has(n));
let failed = 0;
// One case at a time: each pi runs a Claude Code child, and 16 GB holds few at once.
for (const n of names) {
	let checks;
	try {
		checks = await CASES[n]();
	} catch (e) {
		checks = [[`error: ${String(e.message ?? e).slice(0, 300)}`, false]];
	}
	const bad = checks.filter(([, ok]) => !ok);
	failed += bad.length;
	console.log(`${bad.length ? "FAIL" : "pass"} ${n}: ${checks.map(([c, ok]) => `${ok ? "+" : "-"}${c}`).join(", ")}`);
}
console.log(`${MODEL}: ${failed ? `${failed} check(s) failed` : "all checks pass"}`);
process.exit(failed ? 1 : 0);
