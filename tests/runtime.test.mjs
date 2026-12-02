import test from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Journal, Jobs } from "../dist/main/runtime.js";

test("a replacement request waits for the canceled turn to release its action", async () => {
	const path = mkdtempSync(join(tmpdir(), "jarvis-job-"));
	const journal = new Journal(path),
		jobs = new Jobs(journal),
		order = [];
	try {
		let release, start;
		const begun = new Promise((resolve) => {
			start = resolve;
		});
		const first = jobs.run("ask", "old", async (signal) => {
			order.push("old");
			start();
			await new Promise((resolve) => {
				release = resolve;
			});
			order.push("settled");
			signal.throwIfAborted();
		});
		const rejected = assert.rejects(first, { name: "AbortError" });
		await begun;
		const next = jobs.run("ask", "new", async () => {
			order.push("new");
			return 2;
		});
		assert.deepEqual(order, ["old"]);
		release();
		await rejected;
		assert.equal(await next, 2);
		assert.deepEqual(order, ["old", "settled", "new"]);
		await journal.flush();
		const log = readFileSync(journal.path, "utf8")
			.trim()
			.split("\n")
			.map((line) => JSON.parse(line));
		assert.deepEqual(
			log.map((item) => item.outcome),
			["cancelled", "ok"],
		);
		assert.ok(
			log.every((item) => item.event === "ask" && Number.isFinite(item.ms)),
		);
	} finally {
		await journal.flush();
		rmSync(path, { recursive: true });
	}
});
