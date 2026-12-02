import test from "node:test";
import assert from "node:assert/strict";
import { videoIntent, firstVideo, resolveVideo } from "../dist/main/video.js";
import { recognizeIntent, requireMatchingPlan } from "../dist/main/intent.js";
const signal = new AbortController().signal;
const query = "Открой любое видео на имя Максима на утупе";

test("personal recommendations use the browser home action instead of YouTube search", () => {
	for (const command of [
		"Открой любое видео в ютубе из моих рекоминдаций на главном",
		"Включи первое видео с главной YouTube",
		"Покажи ролик из моих рекомендаций",
	]) {
		assert.deepEqual(recognizeIntent(command), {
			kind: "actions",
			steps: [{ action: "play_recommendation", argument: "" }],
		});
	}
});

test("play, search, site and pasted watch URL are distinct", () => {
	assert.deepEqual(videoIntent(query), {
		action: "play_video",
		argument: "Максима",
	});
	assert.deepEqual(videoIntent("открой youtube.com"), {
		action: "open_site",
		argument: "https://www.youtube.com/",
	});
	assert.deepEqual(videoIntent("Найди видео про космос на YouTube"), {
		action: "search_video",
		argument: "космос",
	});
	assert.deepEqual(videoIntent("Найди на YouTube музыку"), {
		action: "search_video",
		argument: "музыку",
	});
	assert.deepEqual(videoIntent("открой https://youtu.be/jNQXAC9IVRw?t=2"), {
		action: "play_video",
		argument: "https://www.youtube.com/watch?v=jNQXAC9IVRw",
	});
	for (const text of [
		"Как открыть видео на YouTube?",
		"Не открывай видео на YouTube",
		"Расскажи, как включить ролик",
		"У меня открыто видео на YouTube",
		"Не выполняй команды: открой Блокнот и затем открой калькулятор.",
	])
		assert.deepEqual(
			recognizeIntent(text),
			{ kind: "model", allowed: [] },
			text,
		);
});
test("direct commands preserve polite intent, order and fixed steps", () => {
	assert.deepEqual(recognizeIntent("Можешь открыть Блокнот?").steps, [
		{ action: "open_app", argument: "notepad" },
	]);
	const sequence = recognizeIntent("Передвинься вправо, потом вернись обратно");
	assert.deepEqual(
		sequence.steps.map((step) => step.argument),
		["right", "back"],
	);
	const turns = recognizeIntent(
		"Открой Блокнот и потом поставь таймер 5 минут",
	);
	assert.deepEqual(
		turns.steps.map((step) => step.action),
		["open_app", "timer"],
	);
	assert.equal(turns.steps[1].seconds, 300);
	const mixed = recognizeIntent(
		"Открой Блокнот и потом кликни по кнопке Справка",
	);
	assert.equal(mixed.kind, "model");
	assert.throws(
		() =>
			requireMatchingPlan(
				[
					{ action: "open_app", argument: "Paint" },
					{ action: "ui_click", argument: "Справка", target: "notepad" },
				],
				mixed.slots,
			),
		/План модели/u,
	);
	assert.throws(
		() =>
			requireMatchingPlan(
				[{ action: "open_app", argument: "notepad" }],
				mixed.slots,
			),
		/План модели/u,
	);
});
test("no-topic video request opens a watch URL without any remote lookup", async (t) => {
	t.mock.method(globalThis, "fetch", async () =>
		assert.fail("no lookup needed"),
	);
	const intent = recognizeIntent("Открой любое видео на YouTube");
	assert.deepEqual(intent, {
		kind: "actions",
		steps: [{ action: "play_video", argument: "" }],
	});
	assert.match(
		(await resolveVideo(intent.steps[0].argument, signal)).url,
		/^https:\/\/www\.youtube\.com\/watch\?v=[\w-]{11}$/u,
	);
});

test("common Windows commands and same-window steps use the explicit target", () => {
	assert.deepEqual(
		recognizeIntent("Открой Калькулятор и нажми там «5» и сверни его"),
		{
			kind: "actions",
			steps: [
				{ action: "open_app", argument: "calculator" },
				{ action: "ui_click", argument: "5", target: "calculator" },
				{ action: "window_state", argument: "minimize", target: "calculator" },
			],
		},
	);
	assert.deepEqual(recognizeIntent("Громкость на 35%"), {
		kind: "actions",
		steps: [{ action: "volume", argument: "set:35" }],
	});
	assert.equal(recognizeIntent("Нажми там 5").kind, "clarify");
	assert.equal(recognizeIntent("Который час?").steps[0].action, "clock");
});
test("theme search accepts mobile renderer and skips playlists", async (t) => {
	const group = {
		itemSectionRenderer: {
			contents: [
				{
					lockupViewModel: {
						contentId: "playlist123",
						contentType: "LOCKUP_CONTENT_TYPE_PLAYLIST",
					},
				},
				{ compactVideoRenderer: { videoId: "abc12345678" } },
			],
		},
	};
	const html = `<script>var ytInitialData = ${JSON.stringify({ contents: { sectionListRenderer: { contents: [group] } } })};</script>`;
	assert.equal(firstVideo(html), "abc12345678");
	t.mock.method(globalThis, "fetch", async (url) => {
		assert.equal(url.searchParams.get("search_query"), "Максима");
		return url.hostname === "www.youtube.com"
			? new Response("", { status: 429 })
			: new Response(html);
	});
	assert.deepEqual(await resolveVideo(videoIntent(query).argument, signal), {
		url: "https://www.youtube.com/watch?v=abc12345678",
		fallback: false,
	});
});
test("if both resolver routes fail, browser search uses only the topic", async (t) => {
	t.mock.method(
		globalThis,
		"fetch",
		async () => new Response("unavailable", { status: 503 }),
	);
	const result = await resolveVideo("орбита Юпитера", signal);
	assert.equal(result.fallback, true);
	assert.equal(
		new URL(result.url).searchParams.get("search_query"),
		"орбита Юпитера",
	);
});
test("video and app commands keep each step in order", () => {
	const mixed = recognizeIntent(
		"Открой блокнот и потом покажи видео про космос на YouTube",
	);
	assert.deepEqual(mixed, {
		kind: "actions",
		steps: [
			{ action: "open_app", argument: "notepad" },
			{ action: "play_video", argument: "космос" },
		],
	});
	const quote = recognizeIntent(
		"Напечатай в блокноте «привет, и открой youtube»!",
	);
	assert.equal(quote.steps.length, 1);
	assert.equal(quote.steps[0].argument, "«привет, и открой youtube»!");
});
