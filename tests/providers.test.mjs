import { test } from "node:test";
import assert from "node:assert/strict";
import { chat, speak, transcript, config } from "../dist/main/providers.js";
import { defaults } from "../dist/main/settings.js";
import { cloudRuBase, gigaChat4 } from "../dist/shared/cloudru.js";
import { mkdtempSync, writeFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
const signal = new AbortController().signal;
const options = { history: [], facts: [], delta: () => {} };
const direct = { base: "https://example.test", key: "test", model: "test" };
test("Cloud.ru uses the selected GigaChat 4 endpoint and a scoped key for GigaASR", async (t) => {
	const c = { base: cloudRuBase, key: "cloud-test", fish: "fish-test" };
	const speech = { ...defaults, asrProvider: "cloudru" };
	t.mock.method(globalThis, "fetch", async (url, init) => {
		assert.equal(init.headers.Authorization, "Bearer cloud-test");
		if (url === `${cloudRuBase}/audio/transcriptions`) {
			assert.equal(init.body.get("model"), "GigaChat/GigaASR");
			assert.equal(init.body.get("file").type, "audio/wav");
			assert.equal(init.body.get("language"), "ru");
			assert.equal(init.body.get("response_format"), "text");
			return new Response("Инвок, привет!");
		}
		assert.equal(url, `${cloudRuBase}/chat/completions`);
		assert.equal(JSON.parse(init.body).model, gigaChat4);
		return Response.json({ choices: [{ message: { content: "Готов." }, finish_reason: "stop" }] });
	});
	assert.deepEqual(await chat(c, defaults, "Привет", signal, options), { kind: "text", text: "Готов." });
	assert.equal(await transcript(c, new ArrayBuffer(16), signal, speech), "Инвок, привет!");
	await assert.rejects(transcript(direct, new ArrayBuffer(16), signal, speech), /ключ Cloud.ru/u);
});
test("Fish returns clean speech for wake detection, including legacy tagged output", async (t) => {
	t.mock.method(globalThis, "fetch", async (_, init) => {
		assert.equal(init.headers.model, "transcribe-2-pro");
		assert.equal(init.body.get("diarize"), "false");
		assert.equal(init.body.get("tag_audio_events"), "false");
		assert.equal(init.body.get("language"), "ru");
		assert.ok(init.body.getAll("keyterms").includes("Maksa"));
		assert.ok(init.body.getAll("keyterms").includes("Макса"));
		return Response.json({ text: "<|speaker:0|> [curious] Maxa, привет!" });
	});
	assert.equal(
		await transcript({ fish: "sample" }, new ArrayBuffer(16), signal, {
			name: "Maksa",
			wakeAlias: "",
		}),
		"Maxa, привет!",
	);
});
test("auto mode uses the paired server first and finishes at DONE on an open connection", async (t) => {
	t.mock.method(globalThis, "fetch", async (url, init) => {
		assert.equal(url, "https://aeth.hvmforum.space/chat/completions");
		assert.equal(
			JSON.parse(init.body).chat_template_kwargs.enable_thinking,
			false,
		);
		return new Response(
			new ReadableStream({
				start(c) {
					c.enqueue(
						new TextEncoder().encode(
							'data: {"choices":[{"delta":{"content":"OK"}}]}\n\ndata: [DONE]\n\n',
						),
					);
				},
			}),
		);
	});
	assert.deepEqual(
		await chat(
			{
				freeRouter: true,
				base: "https://aeth.hvmforum.space",
				key: "test",
				model: "Qwen-3.8-27B-uncensored",
			},
			defaults,
			"hello",
			signal,
			options,
		),
		{ kind: "text", text: "OK" },
	);
});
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
		chat({}, defaults, "hello", signal, options),
		/настройках API/,
	);
});
test("auto uses the healthy cloud first and falls back to Qwen without reusing cloud credentials locally", async (t) => {
	const endpoint = {
		base: "http://127.0.0.1:41213/v1",
		key: "per-turn",
		model: "local-qwen",
	};
	let healthy = true;
	let starts = 0;
	const routes = [];
	t.mock.method(globalThis, "fetch", async (url, init) => {
		const isLocal = url.startsWith(endpoint.base);
		assert.equal(
			init.headers.Authorization,
			`Bearer ${isLocal ? endpoint.key : direct.key}`,
		);
		if (isLocal)
			assert.equal(
				JSON.parse(init.body).chat_template_kwargs.enable_thinking,
				false,
			);
		if (!isLocal && !healthy) return new Response("", { status: 503 });
		return Response.json({
			choices: [{ message: { content: isLocal ? "На ПК" : "В облаке" } }],
		});
	});
	const withFallback = {
		...options,
		localOrder: "fallback",
		local: async () => {
			starts++;
			return endpoint;
		},
		onRoute: (route) => routes.push(route),
	};
	assert.equal(
		(await chat(direct, defaults, "Привет", signal, withFallback)).text,
		"В облаке",
	);
	assert.equal(starts, 0);
	healthy = false;
	assert.equal(
		(await chat(direct, defaults, "Привет", signal, withFallback)).text,
		"На ПК",
	);
	assert.deepEqual(routes, ["api", "api", "local"]);
	assert.equal(starts, 1);
});

test("the verified Qwen on the saved endpoint skips model discovery for a greeting", async (t) => {
	t.mock.method(globalThis, "fetch", async (url, init) => {
		assert.equal(url, "https://aeth.hvmforum.space/chat/completions");
		const body = JSON.parse(init.body);
		assert.equal(body.model, "Qwen-3.8-27B-uncensored");
		assert.equal(body.chat_template_kwargs.enable_thinking, false);
		return Response.json({
			choices: [{ message: { content: "Здравствуй." } }],
		});
	});
	assert.equal(
		(
			await chat(
				{ base: "https://aeth.hvmforum.space", key: "fixture" },
				defaults,
				"Привет",
				signal,
				{ ...options, short: true },
			)
		).text,
		"Здравствуй.",
	);
});
test("short replies disable Qwen reasoning only on the documented endpoints", async (t) => {
	const bodies = [];
	t.mock.method(globalThis, "fetch", async (_, init) => {
		bodies.push(JSON.parse(init.body));
		return Response.json({ choices: [{ message: { content: "Готово." } }] });
	});
	for (const [base, model] of [
		["https://api.groq.com/openai/v1", "qwen/qwen3.8-27b"],
		["https://api.cerebras.ai/v1", "qwen-3.8-27b"],
	]) {
		const credentials = { key: "demo", base, model };
		await chat(credentials, defaults, "Как дела?", signal, {
			...options,
			short: true,
		});
		await chat(credentials, defaults, "Докажи теорему", signal, options);
	}
	await chat(direct, defaults, "Как дела?", signal, {
		...options,
		short: true,
	});
	assert.deepEqual(
		bodies.map((body) => body.reasoning_effort),
		["none", undefined, "none", undefined, undefined],
	);
	assert.ok(bodies.every((body) => body.stream));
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
test("streamed function arguments form one completed plan", async (t) => {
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
	const result = await chat(direct, defaults, "date", signal, {
		...options,
		allowed: ["clock"],
	});
	assert.deepEqual(result, {
		kind: "plan",
		steps: [{ action: "clock", argument: "date" }],
	});
});

test("a completed JSON action in a disconnected stream stays inert", async (t) => {
	const line = {
		choices: [
			{
				delta: {
					tool_calls: [
						{
							index: 0,
							function: {
								name: "desktop_action",
								arguments: '{"action":"clock","argument":"date"}',
							},
						},
					],
				},
			},
		],
	};
	t.mock.method(
		globalThis,
		"fetch",
		async () => new Response(`data: ${JSON.stringify(line)}\n\n`),
	);
	await assert.rejects(
		chat(direct, defaults, "date", signal, { ...options, allowed: ["clock"] }),
		/оборвалось/u,
	);
});

test("function calls are sorted by model index once finish_reason arrives", async (t) => {
	const line = {
		choices: [
			{
				finish_reason: "tool_calls",
				delta: {
					tool_calls: [
						{
							index: 1,
							function: {
								name: "desktop_action",
								arguments:
									'{"action":"ui_type","target":"notepad","argument":"Hi"}',
							},
						},
						{
							index: 0,
							function: {
								name: "desktop_action",
								arguments: '{"action":"open_app","argument":"notepad"}',
							},
						},
					],
				},
			},
		],
	};
	t.mock.method(
		globalThis,
		"fetch",
		async () => new Response(`data: ${JSON.stringify(line)}\n\n`),
	);
	const result = await chat(direct, defaults, "open and type", signal, {
		...options,
		allowed: ["open_app", "ui_type"],
	});
	assert.deepEqual(
		result.steps.map((step) => step.action),
		["open_app", "ui_type"],
	);
});

test("a vanished automatic model refreshes its catalogue once", async (t) => {
	let lists = 0;
	const requests = [];
	t.mock.method(globalThis, "fetch", async (url, init) => {
		if (url.endsWith("/models"))
			return Response.json({ data: [{ id: `test-${++lists}` }] });
		const { model } = JSON.parse(init.body);
		requests.push(model);
		return model === "test-1"
			? new Response("", { status: 404 })
			: Response.json({ choices: [{ message: { content: "Recovered." } }] });
	});
	assert.deepEqual(
		await chat(
			{ base: "https://retired.example.test/v1", key: "test" },
			defaults,
			"hello",
			signal,
			options,
		),
		{ kind: "text", text: "Recovered." },
	);
	assert.deepEqual(requests, ["test-1", "test-2"]);
});
