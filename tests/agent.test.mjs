import assert from "node:assert/strict";
import { test } from "node:test";
import { agentRequest, research } from "../dist/main/agent.js";
import { recognizeIntent } from "../dist/main/intent.js";

const signal = new AbortController().signal;

test("agent uses observed pages, continues by link number, and lists real sources", async () => {
	const first = "https://example.test/guide";
	const second = "https://example.test/details";
	const request = agentRequest(`Агент: открой ${first} и найди инструкцию`);
	const calls = [];
	const stages = [];
	let page = first;
	const result = await research(
		request,
		undefined,
		signal,
		async (step) => {
			calls.push(step.action);
			if (step.action === "browser_open") return { text: "Открыл страницу" };
			if (step.action === "browser_follow") {
				assert.equal(step.argument, "2");
				page = second;
				return { text: "Перешёл по ссылке" };
			}
			assert.equal(step.action, "browser_read");
			return {
				text:
					page === first ? "На странице есть инструкция" : "Код действия 4827",
				source: { kind: "web", title: "Инструкция", url: page },
				links: page === first ? ["Новости", "Инструкция"] : [],
			};
		},
		async (_, context) => {
			assert.ok(context.observations.some((item) => item.url === first));
			if (page === first) {
				assert.ok(
					context.observations.some(
						(item) =>
							item.action === "browser_links" &&
							item.text.includes("2. Инструкция"),
					),
				);
				return {
					kind: "plan",
					steps: [{ action: "browser_follow", argument: "2" }],
				};
			}
			assert.ok(
				context.observations.some((item) => item.text === "Код действия 4827"),
			);
			return { kind: "text", text: "Код из инструкции — 4827." };
		},
		(step) => stages.push(step.phase),
	);
	assert.deepEqual(calls, [
		"browser_open",
		"browser_read",
		"browser_follow",
		"browser_read",
	]);
	assert.ok(stages.includes("running") && stages.includes("settled"));
	assert.ok(
		result.text.includes("4827") &&
			result.text.includes(first) &&
			result.text.includes(second),
	);
});

test("agent can't browse with words learned from an attached file or execute new file paths", async () => {
	const request = agentRequest(
		"Агент: найди в интернете документацию Electron",
	);
	const calls = [];
	let round = 0;
	const result = await research(
		request,
		{
			text: "Локальная фраза H8742_CONFIDENTIAL",
			source: { kind: "file", title: "пример.txt" },
		},
		signal,
		async (step) => {
			calls.push(step);
			assert.equal(step.action, "browser_search");
			assert.equal(step.argument, "документацию Electron");
			throw new Error("Страница недоступна.");
		},
		async (_, context) => {
			if (context.stream)
				return { kind: "text", text: "Прочитан приложенный файл." };
			round++;
			if (round === 1)
				return {
					kind: "plan",
					steps: [{ action: "read_document", argument: "api.txt" }],
				};
			if (round === 2)
				return {
					kind: "plan",
					steps: [{ action: "browser_search", argument: "H8742_CONFIDENTIAL" }],
				};
			if (round === 3)
				return {
					kind: "plan",
					steps: [
						{ action: "browser_search", argument: "документацию Electron" },
					],
				};
			return { kind: "text", text: "Этот вывод по сайту выдуман." };
		},
		() => {},
	);
	assert.equal(calls.length, 1);
	assert.match(
		result.text,
		/Веб-источники для этой задачи получить не удалось/u,
	);
	assert.doesNotMatch(result.text, /выдуман/u);
});

test("normal browser and file commands remain direct", () => {
	assert.deepEqual(recognizeIntent("Открой ссылку 2 в браузере").steps, [
		{ action: "browser_follow", argument: "2" },
	]);
	assert.deepEqual(recognizeIntent("Покажи кнопки в браузере").steps, [
		{ action: "browser_buttons", argument: "" },
	]);
	assert.deepEqual(recognizeIntent("Прочитай файл «Пример дела.pdf»").steps, [
		{ action: "read_document", argument: "«Пример дела.pdf»" },
	]);
	assert.ok(!agentRequest("Как дела?"));
});

test("agent saves a researched answer using the requested name and verified source", async () => {
	const url = "https://example.test/guide";
	const request = agentRequest(
		`Агент: открой ${url} и сохрани краткий итог в файл «итог.txt»`,
	);
	assert.equal(request.output, "итог.txt");
	assert.deepEqual(request.files, []);
	const calls = [];
	const result = await research(
		request,
		undefined,
		signal,
		async (step) => {
			calls.push(step);
			if (step.action === "browser_open") return { text: "Открыл страницу" };
			if (step.action === "browser_read")
				return {
					text: "Код 2149",
					source: { kind: "web", title: "Инструкция", url },
				};
			assert.equal(step.action, "create_text_file");
			assert.equal(step.target, "итог.txt");
			assert.ok(step.argument.includes("2149") && step.argument.includes(url));
			return { text: "Создал файл итог.txt", artifact: "итог.txt" };
		},
		async (_, context) => {
			assert.ok(
				context.observations.some((observation) => observation.url === url),
			);
			return { kind: "text", text: "Код 2149." };
		},
		() => {},
	);
	assert.deepEqual(
		calls.map((call) => call.action),
		["browser_open", "browser_read", "create_text_file"],
	);
	assert.match(result.text, /Создал файл итог.txt/u);
});

test("agent binds a click to the requested and inspected Windows window", async () => {
	const request = agentRequest(
		"Агент: проверь кнопки в окне «Тест Windows» и нажми «Применить»",
	);
	const calls = [];
	let turns = 0;
	await research(
		request,
		undefined,
		signal,
		async (step) => {
			calls.push(step);
			return step.action === "ui_inspect"
				? { text: "Button: Применить" }
				: { text: "Нажатие передано" };
		},
		async () => {
			if (++turns > 2) return { kind: "text", text: "Готово." };
			return {
				kind: "plan",
				steps: [
					{
						action: "ui_click",
						argument: turns === 1 ? "Другая кнопка" : "Применить",
						target: "Другое окно",
					},
				],
			};
		},
		() => {},
	);
	assert.deepEqual(calls, [
		{ action: "ui_inspect", argument: "", target: "Тест Windows" },
		{ action: "ui_click", argument: "Применить", target: "Тест Windows" },
	]);
});
