import { randomUUID } from "node:crypto";
import { agentRequest, evidenceLines, research } from "./agent.js";
import { recognizeIntent, requireMatchingPlan } from "./intent.js";
import {
	PlanError,
	runSteps,
	type StepProgress,
	type ToolAction,
	type ToolCall,
	type ToolResult,
} from "./harness.js";
import {
	chat,
	type Config,
	type ModelOptions,
	type ModelRoute,
} from "./providers.js";
import type { LocalAccess } from "./local-model.js";
import { toolSchema } from "./tools.js";
import type { Store } from "./store.js";
import type { Message } from "../shared/types.js";
import { gigaChat4 } from "../shared/cloudru.js";

type CallTool = (call: ToolCall, signal: AbortSignal) => Promise<ToolResult>;
interface Events {
	delta: (value: string) => void;
	progress: (value: StepProgress) => void;
	route: (value: ModelRoute, maySpeakEarly: boolean) => void;
}

const safeSpeech = new Set<ToolAction>([
	"open_site",
	"web_search",
	"browser_open",
	"browser_follow",
	"browser_click",
	"browser_back",
	"play_video",
	"play_recommendation",
	"search_video",
	"open_app",
	"volume",
	"timer",
	"note",
	"clipboard_write",
	"clock",
	"window_focus",
	"window_state",
	"ui_key",
	"ui_type",
	"move_self",
]);

const shortConversation =
	/^(?:(?:привет|приветик|салют|здравствуй|здравствуйте|hey|hello|hi)\s+)?(?:как (?:у тебя )?(?:дела|жизнь|настроение)(?: у тебя)?|как ты(?: там)?|как сам|как тебя зовут|кд(?: чд)?|how are you|how.s it going|what.s your name|what is your name|привет|здравствуй|здравствуйте|спасибо|thanks|hi|hello|hey|ты (?:тут|здесь))$/iu;
const normalize = (text: string) =>
	text
		.toLowerCase()
		.replace(/[^\p{L}\p{N}\s]/gu, " ")
		.replace(/\s+/gu, " ")
		.trim();

export async function answer(
	db: Store,
	config: () => Config,
	input: string,
	signal: AbortSignal,
	execute: CallTool,
	events: Events,
	local?: LocalAccess,
	attached?: ToolResult,
) {
	signal.throwIfAborted();
	const text = input.trim().slice(0, 8000);
	if (!text) throw new Error("Введите сообщение.");
	const settings = db.settings();
	const stepNotes: string[] = [];
	const stepSpeech: string[] = [];
	const run = (steps: ToolCall[], allowed?: readonly ToolAction[]) =>
		runSteps(
			steps,
			signal,
			async (step) => {
				const result = await execute(step, signal);
				const say = safeSpeech.has(step.action)
					? result.text
					: step.action === "clipboard_read"
						? "Содержимое буфера выведено в диалог."
						: "Результат выведен в диалог.";
				stepNotes.push(
					result.analyze ? "Подготовил данные для запрошенного анализа." : say,
				);
				stepSpeech.push(say);
				return result;
			},
			events.progress,
			allowed,
		);
	const agent = agentRequest(text);
	const goal = agent?.goal ?? text;
	const intent = recognizeIntent(goal);
	const normalized = normalize(goal);
	const short = !attached && shortConversation.test(normalized);
	const privateResearch = Boolean(
		attached || agent?.screen || agent?.desktop || agent?.files.length,
	);
	const previous =
		/^(?:что я (?:только что |последним )?(?:сказал[аи]?|спросил[аи]?|просил[аи]?)|какой был мой последний запрос|what did i (?:just )?(?:say|ask))$/u.test(
			normalized,
		);
	const now =
		/который час|сколько времени|какое сегодня число|какая сегодня дата|what time is it|today.s date/iu.test(
			text,
		)
			? `Локальные дата и время пользователя ${new Date().toLocaleString("ru-RU")}`
			: "";
	const recent = normalized.match(
		/^(?:покажи|прочитай) последние (\d{1,2}) (?:сообщени[йя]|реплик[и]?)(?: из (?:нашей )?переписки)?$/u,
	);
	const archive = text.match(
		/^(?:найди|поищи) в (?:нашей )?переписке\s+(.+)/iu,
	);
	const memory = text.match(/^(?:запомни|remember)\s+([\s\S]+)/iu);
	let usedTools = false;
	let spoken = "";
	async function requestModel(
		input: string,
		options: {
			allowed?: readonly ToolAction[];
			attachment?: ToolResult;
			hint?: string;
			observations?: ModelOptions["observations"];
			stream?: boolean;
		} = {},
	) {
		const { allowed, attachment, observations } = options;
		const usingSources = Boolean(attachment || observations);
		const history =
			settings.historyEnabled && !short && !usingSources
				? db.conversation(input)
				: [];
		const facts =
			settings.memoryEnabled && !short && !usingSources ? db.facts(input) : [];
		const prior =
			previous && settings.historyEnabled ? db.lastUserContext() : undefined;
		const hint = [
			now,
			prior ? `Последний предыдущий запрос ${JSON.stringify(prior)}` : "",
			allowed?.length &&
			!observations &&
			intent.kind === "model" &&
			intent.slots
				? `Сделай по одному вызову на каждый шаг. Порядок и фиксированные параметры ${JSON.stringify(intent.slots)}`
				: "",
			options.hint,
		]
			.filter(Boolean)
			.join("\n");
		const localCanRead = Boolean(local && (!attachment?.image || local.vision));
		const privateSource =
			privateResearch ||
			Boolean(
				attachment?.source?.kind === "file" ||
					attachment?.source?.kind === "screen",
			);
		const preferVision = Boolean(attachment?.image && local?.vision);
		const localOnly =
			settings.modelMode === "local" ||
			(preferVision && settings.model === gigaChat4) ||
			(settings.modelMode === "auto" &&
				localCanRead &&
				(privateSource || preferVision));
		const credentials = localOnly ? {} : config();
		const localOrder = localOnly
			? "only"
			: settings.modelMode === "auto" && localCanRead
				? credentials.base && credentials.key
					? "fallback"
					: "first"
				: undefined;
		return chat(credentials, settings, input, signal, {
			history,
			facts,
			short: short && !usingSources,
			hint,
			allowed,
			attachment,
			observations,
			delta: options.stream === false ? () => {} : events.delta,
			schema: allowed?.length ? toolSchema(allowed) : undefined,
			onRoute: (route) =>
				events.route(route, !usedTools && !allowed?.length && !usingSources),
			local: local?.start,
			localOrder,
		});
	}
	async function usePlan(steps: ToolCall[], allowed?: readonly ToolAction[]) {
		usedTools = true;
		const result = await run(steps, allowed);
		spoken = stepSpeech.join(" ");
		if (!result.analyze) return result.text;
		const analysis = await requestModel(goal, { attachment: result });
		if (analysis.kind !== "text")
			throw new Error("Не удалось получить анализ.");
		spoken = [...stepSpeech.slice(0, -1), "Анализ выведен в диалог."].join(" ");
		return (
			[result.notice, analysis.text].filter(Boolean).join("\n") +
			evidenceLines(result.source ? [result.source] : [])
		);
	}
	async function planned(allowed: readonly ToolAction[]): Promise<string> {
		for (let attempt = 0; ; attempt++) {
			try {
				const result = await requestModel(goal, {
					allowed,
					hint: attempt
						? "Предыдущий план не прошёл проверку. Укажи только разрешённые действия и заполни параметры."
						: undefined,
				});
				if (result.kind === "plan") {
					requireMatchingPlan(
						result.steps,
						intent.kind === "model" ? (intent.slots ?? []) : [],
					);
					return await usePlan(result.steps, allowed);
				}
				if (allowed.length) {
					const question =
						result.text.length < 190 && /^[^.!?]+\?$/u.test(result.text)
							? result.text
							: "";
					return (
						question ||
						"Модель не предложила выполнимое действие. Уточни, что нужно открыть или изменить."
					);
				}
				return result.text;
			} catch (error) {
				if (
					attempt ||
					!allowed.length ||
					!(error instanceof PlanError) ||
					!error.invalid
				)
					throw error;
				usedTools = false;
			}
		}
	}
	let reply: string;
	const direct =
		intent.kind === "actions" &&
		intent.steps.some(({ action }) =>
			[
				"play_recommendation",
				"create_text_file",
				"browser_type",
				"browser_click",
				"browser_scroll",
				"ui_click",
				"ui_type",
			].includes(action),
		);
	if (
		agent &&
		(attached ||
			agent.output ||
			(!direct &&
				(agent.web || agent.screen || agent.desktop || agent.files.length)))
	) {
		usedTools = true;
		const outcome = await research(
			agent,
			attached,
			signal,
			execute,
			(input, options) =>
				requestModel(input, { ...options, stream: options.stream ?? false }),
			events.progress,
		);
		reply = outcome.text;
		spoken = privateResearch
			? "Результат и источники в диалоге."
			: outcome.spoken;
		stepNotes.push("Запрос обработан в режиме агента.");
	} else if (attached) {
		usedTools = true;
		const result = await requestModel(goal, { attachment: attached });
		if (result.kind !== "text")
			throw new Error("Не удалось прочитать вложение.");
		reply =
			result.text + evidenceLines(attached.source ? [attached.source] : []);
		spoken = "Разбор файла в диалоге.";
		stepNotes.push("Прочитал приложенный файл.");
	} else if (recent || archive) {
		const rows = recent
			? db.history(Math.max(1, Math.min(20, Number(recent[1]))))
			: db.searchHistory(archive?.[1] ?? "");
		const found = rows
			.map(
				(row) => `${row.role === "user" ? "Ты" : settings.name} · ${row.text}`,
			)
			.join("\n");
		reply = found || "Подходящих сообщений пока нет.";
		usedTools = true;
		spoken = found ? "Сообщения выведены в диалог." : reply;
		stepNotes.push("Просмотрел переписку локально.");
	} else if (memory) {
		db.remember(memory[1]);
		reply = "Сохранил в памяти.";
		usedTools = true;
		spoken = reply;
		stepNotes.push(reply);
	} else if (intent.kind === "clarify") {
		reply = intent.text;
		usedTools = true;
		spoken = reply;
	} else if (intent.kind === "actions") {
		reply = await usePlan(intent.steps);
	} else {
		reply = await planned(intent.allowed);
	}
	signal.throwIfAborted();
	const make = (role: Message["role"], value: string): Message => ({
		id: randomUUID(),
		role,
		text: value,
		at: Date.now(),
	});
	const user = make("user", text),
		response = make("assistant", reply);
	db.addExchange(user, response, usedTools, stepNotes.join(" "));
	return {
		user,
		answer: response,
		local: usedTools,
		spoken: usedTools ? spoken || reply : reply,
	};
}
