import test from "node:test";
import assert from "node:assert/strict";
import { notepadPlan, runSteps } from "../dist/main/harness.js";
import { captionTrack } from "../ui/captions.js";

const signal = new AbortController().signal;
const plan = notepadPlan("Открой Блокнот, затем напечатай там Привет, мир!");

test("open and type preserves dictated punctuation and waits for launch", async () => {
	const finished = [];
	const output = await runSteps(plan, signal, async (call) => {
		await new Promise((resolve) => setImmediate(resolve));
		if (call.action === "ui_type") assert.deepEqual(finished, ["open_app"]);
		finished.push(call.action);
		return { text: call.argument };
	});
	assert.equal(output.text, "notepad\nПривет, мир!");
});
test("invalid plans have no side effects and failed steps are never replayed", async () => {
	const seen = [];
	const run = async (call) => {
		seen.push(call.action);
		if (call.action === "ui_type") throw new Error("окно закрыто");
		return { text: "ok" };
	};
	await assert.rejects(
		runSteps([...plan, { action: "unknown", argument: "" }], signal, run),
	);
	assert.equal(seen.length, 0);
	await assert.rejects(
		runSteps([...plan, ...plan], signal, run),
		/1 из 4.*окно закрыто/u,
	);
	assert.deepEqual(seen, ["open_app", "ui_type"]);
});
test("cancel between steps prevents typing", async () => {
	const controller = new AbortController();
	let count = 0;
	await assert.rejects(
		runSteps(plan, controller.signal, async () => {
			count++;
			controller.abort();
			return { text: "ok" };
		}),
	);
	assert.equal(count, 1);
});
test("captions advance in reading order on actual playback progress", () => {
	const track = captionTrack("Привет. Здесь вторая фраза. Это конец.");
	assert.equal(track(0), "Привет.");
	assert.equal(track(0.5), "Здесь вторая фраза.");
	assert.equal(track(1), "Это конец.");
});
