import { readFileSync, existsSync } from "node:fs";
import { parseEnv } from "node:util";
import { join } from "node:path";
import type { Message, Settings } from "../shared/types.js";
import type { ToolCall, ToolResult } from "./tools.js";
import { loadConfig } from "free-llm/router/src/config.js";
import { catalog, loadCatalog } from "free-llm/router/src/catalog.js";
import { runChat } from "free-llm/router/src/router.js";

export function config(
	folder: string,
	project: string,
	credentialFile = join(project, "api.txt"),
) {
	const load = (file: string) =>
		existsSync(file) ? readFileSync(file, "utf8") : "";
	const env = {
		...parseEnv(load(join(project, ".env"))),
		...parseEnv(load(join(folder, ".env"))),
		...Object.fromEntries(
			Object.entries(process.env).filter(([, v]) => Boolean(v)),
		),
	};
	const credentials = load(credentialFile);
	const fishLine = credentials.match(/^\s*(\S+)\s+-\s*fish audio\s*$/im);
	const paired = credentials.match(
		/^\s*(\S+)\s*\|\s*(https:\/\/[^\s|]+)(?=[ \t]*(?:\||\r?$))/im,
	);
	const custom = Boolean(env.LLM_API_KEY || env.LLM_BASE_URL);
	return {
		freeRouter: !custom,
		fish: env.FISH_API_KEY || fishLine?.[1],
		voice: env.FISH_VOICE_ID,
		key: custom ? env.LLM_API_KEY : paired?.[1],
		base: custom ? env.LLM_BASE_URL : paired?.[2],
		model: env.LLM_MODEL,
	};
}
type Config = Partial<ReturnType<typeof config>>;
let refresh: Promise<unknown> | undefined;
let retryRouterAt = 0;
async function request(url: string, init: RequestInit, signal: AbortSignal) {
	const res = await fetch(url, {
		...init,
		redirect: "error",
		signal: AbortSignal.any([signal, AbortSignal.timeout(60000)]),
	});
	if (!res.ok)
		throw new Error(
			`Сервис вернул HTTP ${res.status}. Проверьте подключение, ключ и баланс.`,
		);
	return res;
}
export async function transcript(
	c: Config,
	bytes: ArrayBuffer,
	signal: AbortSignal,
) {
	if (!c.fish)
		throw new Error("Для распознавания нужен FISH_API_KEY в настройках API.");
	if (!bytes.byteLength || bytes.byteLength > 16_000_000)
		throw new Error("Некорректная длина записи.");
	const form = new FormData();
	form.append("audio", new Blob([bytes], { type: "audio/wav" }), "voice.wav");
	form.append("ignore_timestamps", "true");
	const res = await request(
		"https://api.fish.audio/v1/asr",
		{
			method: "POST",
			headers: { Authorization: `Bearer ${c.fish}`, model: "transcribe-1-pro" },
			body: form,
		},
		signal,
	);
	const data = await res.json();
	if (typeof data.text !== "string")
		throw new Error("Сервис не вернул расшифровку.");
	return data.text;
}
export async function speak(
	c: Config,
	settings: Settings,
	text: string,
	signal: AbortSignal,
) {
	if (!c.fish) throw new Error("Добавьте FISH_API_KEY для озвучивания.");
	const res = await request(
		"https://api.fish.audio/v1/tts",
		{
			method: "POST",
			headers: {
				Authorization: `Bearer ${c.fish}`,
				model: "drama-3",
				"Content-Type": "application/json",
			},
			body: JSON.stringify({
				text,
				format: "mp3",
				reference_id:
					settings.voiceId || c.voice || "bf322df2096a46f18c579d0baa36f41d",
				prosody: { speed: settings.speed },
				temperature: 0.6,
			}),
		},
		signal,
	);
	return res.arrayBuffer();
}
const models = new Map<string, string>();
export async function chat(
	c: Config,
	settings: Settings,
	history: Message[],
	memories: string[],
	text: string,
	signal: AbortSignal,
	delta: (text: string) => void,
	tools?: { schema: unknown; run: (call: ToolCall) => Promise<ToolResult> },
	attachment?: ToolResult,
): Promise<string> {
	if (!c.freeRouter && (!c.base || !c.key))
		throw new Error(
			"Для диалога заполните LLM_BASE_URL и LLM_API_KEY или поместите api.txt в папку настроек.",
		);
	const base = c.base ? new URL(c.base) : undefined;
	if (
		base &&
		(base.protocol !== "https:" ||
			base.username ||
			base.password ||
			base.search ||
			base.hash)
	)
		throw new Error("Для API нужен HTTPS-адрес.");
	const headers = {
		Authorization: `Bearer ${c.key}`,
		"Content-Type": "application/json",
	};
	let model = settings.model || c.model || (base && models.get(base.href));
	if (!model && !c.freeRouter && base) {
		const catalogue = await request(
			`${base.href.replace(/\/$/, "")}/models`,
			{ headers },
			signal,
		);
		const ids = (await catalogue.json()).data
			?.map((row: { id: string }) => row.id)
			.filter((id: unknown) => typeof id === "string") as string[] | undefined;
		model =
			ids?.find((id) => /qwen|gpt|claude|llama|mistral/i.test(id)) || ids?.[0];
		if (!model) throw new Error("Укажите модель диалога в настройках.");
		models.set(base.href, model);
	}
	const content = attachment?.image
		? [
				{ type: "text", text },
				{ type: "image_url", image_url: { url: attachment.image } },
			]
		: attachment
			? `${text}\nДокумент для анализа:\n${attachment.text}`
			: text;
	const messages = [
		{
			role: "system",
			content: `Твоё имя ${JSON.stringify(settings.name)}. Строгий деловой тон. Отвечай сразу по существу на языке пользователя, обычно одним-двумя предложениями. Без приветствий, смайликов, эмодзи и вводных фраз. Детали — по запросу. Используй desktop_action для системных команд. Для видео на YouTube вызывай play_video с поисковой фразой. Не утверждай, что выполнил действие без результата инструмента. Сохранённые факты: ${JSON.stringify(memories)}`,
		},
		...history.map((m) => ({ role: m.role, content: m.text })),
		{ role: "user", content },
	];
	let result = "",
		actionName = "",
		actionArguments = "";
	if (c.freeRouter) {
		if (Date.now() < retryRouterAt && c.key && c.base)
			return chat(
				{ ...c, freeRouter: false },
				settings,
				history,
				memories,
				text,
				signal,
				delta,
				tools,
				attachment,
			);
		const cfg = {
			...loadConfig(),
			max_attempts: 2,
			first_token_timeout_s: 4,
			request_timeout_s: 18,
			log_requests: false,
		};
		refresh ??= loadCatalog(cfg).catch(() => undefined);
		if (!catalog()) await refresh;
		try {
			for await (const event of runChat(
				cfg,
				{
					model:
						settings.model || (attachment?.image ? "auto:vision" : "auto:fast"),
					messages,
					stream: true,
					tools: tools ? [tools.schema] : undefined,
					max_tokens: 512,
				},
				{
					signal: AbortSignal.any([signal, AbortSignal.timeout(14000)]),
					stream: true,
				},
			)) {
				if (event.t === "text" && event.v) {
					result += event.v;
					delta(result);
				}
				if (event.i === 0 && event.t === "tool_start")
					actionName = event.name || "";
				if (event.i === 0 && event.t === "tool_args")
					actionArguments += event.v || "";
			}
			signal.throwIfAborted();
			if (!result.trim() && !actionName)
				throw new Error("Пустой ответ Free-LLM.");
		} catch {
			signal.throwIfAborted();
			if (!result && !actionName && c.base && c.key) {
				retryRouterAt = Date.now() + 60000;
				return chat(
					{ ...c, freeRouter: false },
					settings,
					history,
					memories,
					text,
					signal,
					delta,
					tools,
					attachment,
				);
			}
			throw new Error(
				"Free-LLM не завершил ответ. Проверьте доступность провайдеров маршрутизатора.",
			);
		}
	} else {
		if (!base) throw new Error("Не задан LLM_BASE_URL.");
		const res = await request(
			`${base.href.replace(/\/$/, "")}/chat/completions`,
			{
				method: "POST",
				headers: {
					Authorization: `Bearer ${c.key}`,
					"Content-Type": "application/json",
				},
				body: JSON.stringify({
					model,
					stream: true,
					messages,
					tools: tools ? [tools.schema] : undefined,
				}),
			},
			signal,
		);
		if (!res.body) throw new Error("Пустой ответ модели.");
		const reader = res.body.pipeThrough(new TextDecoderStream()).getReader();
		let buffer = "";
		while (true) {
			const { value = "", done } = await reader.read();
			buffer += value;
			const lines = buffer.split("\n");
			buffer = done ? "" : (lines.pop() ?? "");
			for (const line of lines) {
				if (!line.startsWith("data:")) continue;
				const payload = line.slice(5).trim();
				if (!payload || payload === "[DONE]") continue;
				const update = JSON.parse(payload).choices?.[0]?.delta;
				for (const call of update?.tool_calls || []) {
					if (call.index === 0) {
						actionName += call.function?.name || "";
						actionArguments += call.function?.arguments || "";
					}
				}
				const part = update?.content;
				if (typeof part === "string") {
					result += part;
					delta(result);
				}
			}
			if (done) break;
		}
	}
	if (actionName === "desktop_action" && tools) {
		const output = await tools.run(JSON.parse(actionArguments));
		return output.analyze
			? chat(
					c,
					settings,
					history,
					memories,
					text,
					signal,
					delta,
					undefined,
					output,
				)
			: output.text;
	}
	if (!result.trim()) throw new Error("Модель вернула пустой ответ.");
	return result;
}
