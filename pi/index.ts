// Runs main.ts, and swaps in new code at the start of a turn when a file here changed: no /reload.
import { cpSync, mkdtempSync, readdirSync, rmSync, statSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";
import main from "./main.ts";

const ROOT = fileURLToPath(new URL("..", import.meta.url));
const DIRS = ["hooks", "pi"];
const stamp = () =>
	DIRS.flatMap((d) => readdirSync(join(ROOT, d)).map((f) => `${f}:${statSync(join(ROOT, d, f)).mtimeMs}`)).join();

// pi caches a module by its path, so new code loads from a copy.
async function fresh(): Promise<typeof main> {
	const dir = mkdtempSync(join(tmpdir(), "self-compact-"));
	try {
		for (const d of DIRS) cpSync(join(ROOT, d), join(dir, d), { recursive: true });
		return (await import(join(dir, "pi/main.ts"))).default;
	} finally {
		rmSync(dir, { recursive: true, force: true });
	}
}

export default function (pi: ExtensionAPI) {
	let seen = stamp();
	let offs: (() => void)[] = [];
	// Runs one version; its hooks are kept, so the next version can take them off.
	const run = (version: typeof main) => {
		const mine: (() => void)[] = [];
		const on = (...args: unknown[]) => {
			const off = (pi.on as (...a: unknown[]) => () => void)(...args);
			mine.push(off);
			return off;
		};
		try {
			version({ ...pi, on } as ExtensionAPI, ROOT);
		} catch (err) {
			for (const off of mine) off();
			throw err;
		}
		for (const off of offs) off();
		offs = mine;
	};
	run(main);
	// A pi whose on() gives no way to take a hook off: new code waits for /reload.
	if (offs.some((off) => typeof off !== "function")) return;
	pi.on("before_agent_start", async (_e, ctx) => {
		try {
			const now = stamp();
			if (now === seen) return;
			seen = now;
			run(await fresh());
		} catch (err) {
			// Code that does not load (a file half saved): the version that runs stays.
			if (ctx.hasUI) ctx.ui.notify(`self-compact: new code not loaded, the old code runs (${String(err).slice(0, 160)})`, "warning");
		}
	});
}
