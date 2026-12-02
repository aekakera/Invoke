import type { ChatResult } from "./providers.js";
import {
	maxSteps,
	type Evidence,
	type StepProgress,
	type ToolAction,
	type ToolCall,
	type ToolResult,
} from "./harness.js";

export interface AgentRequest {
	goal: string;
	files: string[];
	urls: string[];
	web: boolean;
	search: boolean;
	screen: boolean;
	desktop?: boolean;
	window?: string;
	windowImage?: boolean;
	button?: string;
	output?: string;
}
type Observation = {
	action: string;
	text: string;
	title?: string;
	url?: string;
};
type Think = (
	input: string,
	options: {
		allowed?: readonly ToolAction[];
		observations?: Observation[];
		attachment?: ToolResult;
		hint: string;
		stream?: boolean;
	},
) => Promise<ChatResult>;
const agentPrefix =
	/^(?:в режиме агента|режим агента|агент|agent)(?:\s*[:,—.-]\s*|\s+)/iu;
const researchVerb =
	/^(?:изучи|исследуй|сравни|собери|проверь|прочитай|открой|найди|проанализируй|объясни|research|compare|find)\s/iu;

export function agentRequest(input: string): AgentRequest | undefined {
	const explicit = agentPrefix.test(input);
	const goal = input.replace(agentPrefix, "").trim();
	if (!goal || /^(?:не\s|никогда\s|don't\s|do not\s)/iu.test(goal)) return;
	const outputMatch =
		/(?:сохрани|запиши)\s+(?:[^!?;\n]*?\s+)?(?:в (?:файл\s+)?|как\s+)(?:[«"]([^»"]+\.txt)[»"]|([^,;!?\n«»"]+?\.txt))(?=[\s.!?…]*$)/iu.exec(
			goal,
		);
	const output = (outputMatch?.[1] || outputMatch?.[2])?.trim();
	const window = /(?:в окне|окно)\s+[«"]([^»"]+)[»"]/iu.exec(goal)?.[1]?.trim();
	const windowImage = Boolean(
		window && /(?:посмотри|опиши|снимок|видно|написано)/iu.test(goal),
	);
	const desktop = Boolean(
		window ||
			/(?:окна|окнах)\s+(?:windows|на компьютере)|(?:список|названия)\s+(?:открытых\s+)?окон|какие окна открыты/iu.test(
				goal,
			),
	);
	const button =
		/(?:нажми|кликни)(?:\s+(?:на|по))?(?:\s+кнопк[уе])?\s+[«"]([^»"]+)[»"]/iu
			.exec(goal)?.[1]
			?.trim();
	const urls = [
		...new Set(
			[...goal.matchAll(/https?:\/\/[^\s«»"<>]+/giu)].map(([url]) =>
				url.replace(/[.,!?;]+$/u, ""),
			),
		),
	].slice(0, 3);
	const wantsWeb =
		/интернет\p{L}*|(?:в сети)|браузер\p{L}*|веб-страниц\p{L}*|ссылк\p{L}*|(?:^|\s)сайт\p{L}*|источник\p{L}*|\bweb\b/iu.test(
			goal,
		);
	const wantsFiles =
		/(?:^|\s)(?:файл\p{L}*|документ\p{L}*|вложени\p{L}*|\bfile\b|\bdocument\b)/iu.test(
			goal,
		);
	const chained =
		/(?:,?\s+(?:и\s+)?(?:затем|потом)\s+|\s+и\s+(?:сравни|найди|проверь|прочитай|перескажи|суммируй|ответь|объясни|выдели)\s+|^(?:исследуй|сравни|собери|изучи)\s)/iu.test(
			goal,
		);
	if (
		!explicit &&
		!output &&
		(!researchVerb.test(goal) ||
			!chained ||
			(!wantsWeb && !wantsFiles && !desktop && !urls.length))
	)
		return;
	const fileRefs =
		/(?:файл|документ|file|document)\s+(?:[«"']([^»"']+)[»"']|([^;!?«»"']{1,240}?\.(?:pdf|docx|txt|md|csv|tsv|json|log|png|jpe?g|webp|bmp))(?=\s|$|[,;.!?]))/giu;
	const files =
		/не\s+(?:читай|открывай|просматривай)\s+(?:файл|документ)/iu.test(goal)
			? []
			: [
					...new Set(
						[
							...goal
								.slice(0, outputMatch?.index ?? goal.length)
								.matchAll(fileRefs),
						].map((match) => (match[1] || match[2]).trim()),
					),
				].slice(0, 3);
	const bareSite = goal.match(
		/(?:открой|изучи|прочитай|суммируй|проверь)\s+(?:(?:сайт|страницу|в браузере)\s+)?([a-z0-9][a-z0-9.-]+\.(?:ru|com|org|net|io|dev|edu)(?:\/[^\s,;]+)?)(?=\s|$|[.,;!?])/iu,
	)?.[1];
	if (bareSite && !urls.length) urls.push(bareSite);
	const web =
		Boolean(urls.length || wantsWeb) &&
		!/не\s+(?:открывай|ищи|используй)\s+(?:браузер|интернет|сайт)/iu.test(goal);
	const search =
		web &&
		/(?:найди|поиск|поищи|собери|исследуй|проверь|источник|find|search)/iu.test(
			goal,
		) &&
		!/не\s+(?:ищи|гугли|отправляй)/iu.test(goal);
	const screen =
		/(?:на экране|посмотр\p{L}* экран|снимок экрана|текст на экране|\bscreen\b)/iu.test(
			goal,
		) && !/не\s+(?:снимай|читай|смотри)/iu.test(goal);
	return {
		goal,
		files,
		urls: web ? urls : [],
		web,
		search,
		screen,
		desktop,
		window,
		windowImage,
		button,
		output,
	};
}

const words = (value: string) =>
	value
		.toLocaleLowerCase()
		.replaceAll("ё", "е")
		.match(/[\p{L}\p{N}]+/gu) ?? [];

export function evidenceLines(sources: Evidence[]) {
	const seen = new Set<string>();
	const lines = sources.flatMap(({ title, url, kind }) => {
		const key = url || `${kind}/${title}`;
		if (seen.has(key)) return [];
		seen.add(key);
		return [`${title.replace(/\s+/gu, " ")}${url ? ` — ${url}` : ""}`];
	});
	return lines.length
		? `\n\nИсточники\n${lines.map((line, index) => `${index + 1}. ${line}`).join("\n")}`
		: "";
}

export async function research(
	request: AgentRequest,
	attached: ToolResult | undefined,
	signal: AbortSignal,
	execute: (step: ToolCall, signal: AbortSignal) => Promise<ToolResult>,
	think: Think,
	progress: (step: StepProgress) => void,
) {
	const observations: Observation[] = [];
	const sources: Evidence[] = [];
	const attempted = new Set<string>();
	const allowed: ToolAction[] = request.web
		? [
				"browser_read",
				"browser_links",
				"browser_follow",
				...(request.search ? ["browser_search" as const] : []),
				...(request.button && !request.window
					? (["browser_buttons", "browser_click"] as const)
					: []),
				...(/прокрут|пролист/iu.test(request.goal)
					? ["browser_scroll" as const]
					: []),
			]
		: [];
	if (request.window && request.button) allowed.push("ui_inspect", "ui_click");
	let count = 0;
	let visibleLinkCount = 0;
	const readLimit = request.output ? maxSteps - 1 : maxSteps;
	const searchGoal = [...request.files, ...request.urls, request.output ?? ""]
		.filter(Boolean)
		.reduce((goal, item) => goal.replaceAll(item, ""), request.goal);
	const goalWords = new Set(words(searchGoal));
	const add = (action: string, text: string, source?: Evidence) => {
		observations.push({
			action,
			text: text.slice(0, 14000),
			title: source?.title,
			url: source?.url,
		});
		if (source) sources.push(source);
	};
	async function record(action: ToolAction, result: ToolResult) {
		if (!result.image) {
			add(action, result.text, result.source);
			if (result.links) {
				visibleLinkCount = result.links.length;
				if (action === "browser_read" && result.links.length)
					add(
						"browser_links",
						result.links
							.map((label, index) => `${index + 1}. ${label}`)
							.join("\n"),
					);
			}
			return;
		}
		const seen = await think(
			`Изучи изображение для задачи пользователя. ${request.goal}`,
			{
				attachment: result,
				hint: "Опиши видимые факты и текст. Укажи, какие детали не читаются. Не делай выводов по недоступной части.",
			},
		);
		if (seen.kind !== "text") throw new Error("Модель не описала изображение.");
		add(action, seen.text, result.source);
	}
	async function run(step: ToolCall) {
		signal.throwIfAborted();
		if (count >= (step.action === "create_text_file" ? maxSteps : readLimit))
			return;
		const key = `${step.action}\0${step.argument}\0${step.target ?? ""}`;
		if (
			attempted.has(key) &&
			!["browser_read", "browser_links"].includes(step.action)
		) {
			add(
				step.action,
				"Действие с тем же аргументом уже проверено. Используй наблюдения или выбери другой шаг.",
			);
			return;
		}
		attempted.add(key);
		if (
			[
				"browser_open",
				"browser_follow",
				"browser_search",
				"browser_click",
				"browser_scroll",
			].includes(step.action)
		)
			visibleLinkCount = 0;
		const event = { action: step.action, index: ++count, total: 0 };
		progress({ ...event, phase: "running" });
		try {
			const result = await execute(step, signal);
			await record(step.action, result);
			if (
				[
					"browser_open",
					"browser_follow",
					"browser_click",
					"browser_scroll",
				].includes(step.action)
			) {
				try {
					await record(
						"browser_read",
						await execute({ action: "browser_read", argument: "" }, signal),
					);
				} catch (error) {
					signal.throwIfAborted();
					add(
						"browser_read",
						String(error instanceof Error ? error.message : error),
					);
				}
			}
			signal.throwIfAborted();
			progress({
				...event,
				phase: "settled",
				status: result.status ?? "verified",
			});
			return result;
		} catch (error) {
			signal.throwIfAborted();
			progress({ ...event, phase: "failed" });
			add(
				step.action,
				`Сбой действия: ${error instanceof Error ? error.message : "Недоступно"}`,
			);
		}
	}
	if (attached) await record("read_document", attached);
	for (const file of request.files) {
		if (file !== attached?.source?.title)
			await run({ action: "read_document", argument: file });
	}
	if (request.screen) await run({ action: "analyze_screen", argument: "" });
	if (request.desktop) {
		if (request.window) {
			if (request.windowImage)
				await run({ action: "analyze_window", argument: request.window });
			if (!request.windowImage || request.button)
				await run({
					action: "ui_inspect",
					argument: "",
					target: request.window,
				});
		} else await run({ action: "window_list", argument: "" });
	}
	for (const url of request.urls)
		await run({ action: "browser_open", argument: url });
	if (request.web && !request.urls.length && !request.search)
		await run({ action: "browser_read", argument: "" });
	let answer = "";
	let modelFailures = 0;
	const guidance =
		"Если нужен следующий шаг, вызови один инструмент и дождись результата. Для browser_follow используй номер из последнего списка ссылок. Для поиска используй слова цели пользователя. Для клика укажи только кнопку из запроса, проверенную инструментом. Когда данных достаточно, ответь по наблюдениям. Укажи, какие данные остались недоступны.";
	for (
		let round = 0;
		allowed.length && count < readLimit && round < 5;
		round++
	) {
		let next: ChatResult;
		try {
			next = await think(request.goal, {
				allowed,
				observations,
				hint: guidance,
			});
		} catch (error) {
			signal.throwIfAborted();
			add(
				"browser",
				`Сбой действия: ${error instanceof Error ? error.message : "Модель недоступна"}`,
			);
			if (++modelFailures > 1) break;
			continue;
		}
		if (next.kind === "text") {
			if (!request.web || sources.some((source) => source.kind === "web")) {
				answer = next.text;
				break;
			}
			const initialQuery = searchGoal
				.match(
					/(?:найди|поищи|собери)\s+(?:в интернете|в сети|в браузере)\s+(.+?)(?:,?\s+(?:и\s+)?(?:сравни|прочитай|проверь|затем)\s+|$)/iu,
				)?.[1]
				?.trim();
			if (
				request.search &&
				initialQuery &&
				!attempted.has(`browser_search\0${initialQuery}\0`)
			)
				await run({
					action: "browser_search",
					argument: initialQuery.slice(0, 500),
				});
			else
				add(
					"browser",
					"Веб-источников пока нет. Получи данные браузером, прежде чем ответить.",
				);
			continue;
		}
		const step = next.steps[0];
		if (
			next.steps.length !== 1 ||
			!step ||
			!allowed.includes(step.action) ||
			typeof step.argument !== "string" ||
			step.argument.length > 500
		) {
			add("browser", "Выбери один разрешённый шаг с корректным аргументом.");
			continue;
		}
		if (
			step.action === "browser_follow" &&
			(!/^[1-9]\d?$/u.test(step.argument.trim()) ||
				Number(step.argument) > visibleLinkCount)
		) {
			add(
				"browser_follow",
				"Выбери номер из последнего списка ссылок. Если списка нет, вызови browser_links.",
			);
			continue;
		}
		if (
			step.action === "browser_search" &&
			(!words(step.argument).length ||
				words(step.argument).some((term) => !goalWords.has(term)))
		) {
			add(
				"browser_search",
				"Для поиска разрешены только слова из текущей задачи. Переформулируй запрос без текста источников.",
			);
			continue;
		}
		const desktopStep =
			step.action === "ui_inspect" || step.action === "ui_click";
		const click = step.action === "ui_click" || step.action === "browser_click";
		if (
			click &&
			(!request.button ||
				step.argument.trim().toLowerCase() !== request.button.toLowerCase())
		) {
			add(step.action, "Используй название кнопки из текущего запроса.");
			continue;
		}
		if (click) {
			const inspection = desktopStep ? "ui_inspect" : "browser_buttons";
			const visible = observations.findLast(
				(item) => item.action === inspection,
			);
			if (
				!visible?.text
					.toLowerCase()
					.includes(step.argument.trim().toLowerCase())
			) {
				await run({
					action: inspection,
					argument: "",
					target: desktopStep ? request.window : undefined,
				});
				continue;
			}
		}
		await run({
			action: step.action,
			argument: step.argument,
			target: desktopStep ? request.window : undefined,
		});
	}
	if (!answer) {
		if (
			!sources.length &&
			(request.web || request.screen || request.files.length || request.desktop)
		) {
			const errors = observations
				.filter((item) => item.text.startsWith("Сбой действия:"))
				.map((item) => item.text)
				.slice(-3);
			return {
				text: [
					"Не удалось прочитать источники для этой задачи.",
					...errors,
				].join("\n"),
				spoken: "Не удалось прочитать источники для этой задачи.",
			};
		}
		const final = await think(request.goal, {
			observations,
			hint: "Заверши задачу словами пользователя. Приводи вывод только по полученным наблюдениям и отмечай пробелы.",
			stream: true,
		});
		if (final.kind !== "text") throw new Error("Агент не завершил ответ.");
		answer = final.text;
	}
	signal.throwIfAborted();
	const missingWeb =
		request.web && !sources.some((source) => source.kind === "web")
			? "\n\nВеб-источники для этой задачи получить не удалось."
			: "";
	const details = answer + missingWeb + evidenceLines(sources);
	const saved = request.output
		? await run({
				action: "create_text_file",
				argument: details,
				target: request.output,
			})
		: undefined;
	const fileNote = request.output
		? saved?.artifact
			? `\n\n${saved.text}`
			: "\n\nНе удалось сохранить TXT. Проверьте путь и имя файла."
		: "";
	return {
		text: details + fileNote,
		spoken:
			answer.length < 330 && !missingWeb
				? answer
				: "Результат и источники в диалоге.",
	};
}
