import { test } from "node:test";
import assert from "node:assert/strict";
import { chat, speak, transcript, config } from "../dist/main/providers.js";
import { defaults } from "../dist/main/settings.js";
import { mkdtempSync, writeFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
const signal = new AbortController().signal;
test("provider pairs first URL and key, accepts additional metadata", () => {
	const folder = mkdtempSync(join(tmpdir(), "ascii-config-"));
	try {
		writeFileSync(
			join(folder, "api.txt"),
			"example-key | https://example.test/v1 | https://ignored.test\nexample-fish - fish audio",
		);
		const c = config(folder, folder);
		assert.equal(c.base, "https://example.test/v1");
		assert.equal(c.key, "example-key");
		assert.equal(c.fish, "example-fish");
	} finally {
		rmSync(folder, { recursive: true });
	}
});
test("missing configuration produces actionable errors", async () => {
	await assert.rejects(
		transcript({}, new ArrayBuffer(16), signal),
		/FISH_API_KEY/,
	);
	await assert.rejects(
		chat({}, defaults, [], [], "hello", signal, () => {}),
		/LLM_BASE_URL/,
	);
});
test("voice errors including billing and offline reach the UI", async (t) => {
	const mock = t.mock.method(
		globalThis,
		"fetch",
		async () => new Response("", { status: 402 }),
	);
	await assert.rejects(
		speak({ fish: "example" }, defaults, "hello", signal),
		/402/,
	);
	mock.mock.mockImplementation(async () => {
		throw new TypeError("fetch failed");
	});
	await assert.rejects(
		transcript({ fish: "example" }, new ArrayBuffer(64), signal),
		/fetch failed/,
	);
});
test("streamed function arguments reassemble and execute once", async (t) => {
	const records = [
		{
			tool_calls: [
				{
					index: 0,
					function: { name: "desktop_action", arguments: '{"action":"clock",' },
				},
			],
		},
		{
			tool_calls: [{ index: 0, function: { arguments: '"argument":"date"}' } }],
		},
	];
	t.mock.method(
		globalThis,
		"fetch",
		async () =>
			new Response(
				`${records.map((delta) => `data: ${JSON.stringify({ choices: [{ delta }] })}\n\n`).join("")}data: [DONE]\n`,
			),
	);
	let calls = 0;
	const result = await chat(
		{ base: "https://example.test", key: "test", model: "test" },
		defaults,
		[],
		[],
		"date",
		signal,
		() => {},
		{
			schema: {},
			run: async (call) => {
				calls++;
				assert.deepEqual(call, { action: "clock", argument: "date" });
				return { text: "today" };
			},
		},
	);
	assert.equal(calls, 1);
	assert.equal(result, "today");
});
