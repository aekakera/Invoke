import { mkdir, open, realpath, unlink } from "node:fs/promises";
import { basename, dirname, extname, isAbsolute, join } from "node:path";
import type { ToolCall } from "./harness.js";

const unquote = (value: string) => value.replace(/^[«"']|[»"']$/gu, "");

export function textFileIntent(command: string): ToolCall | undefined {
	const phrasing = command.replace(
		/^((?:создай|создать|сделай|сделать)\s+(?:мне\s+)?(?:пустой\s+)?(?:\.?txt|тхт))(?=\s|$)(?!\s+файл(?:\s|$))/iu,
		"$1 файл",
	);
	const create = phrasing.match(
		/^(?:создай|создать|сделай|сделать)\s+(?:мне\s+)?(?:пустой\s+)?(?:(текстовый|\.?txt|тхт)\s+)?файл(?:\s+(?:(?:в формате|формата)\s+)?(\.?txt|тхт)(?=\s|$))?(?:\s+([\s\S]+))?$/iu,
	);
	if (!create) return;
	const rest = create[3] ?? "";
	const content =
		/(?:^|\s)с\s+(?:текстом|надписью|содержимым)\s+[:：]?\s*(?=\S)/iu.exec(
			rest,
		);
	const target = unquote(
		(content ? rest.slice(0, content.index) : rest)
			.trim()
			.replace(/(?:^|\s)на рабочем столе$/iu, "")
			.replace(/^(?:с названием|под названием|с именем|под именем)\s+/iu, ""),
	);
	if (!create[1] && !create[2] && !content && !/\.txt$/iu.test(target)) return;
	return {
		action: "create_text_file",
		argument: content
			? unquote(rest.slice(content.index + content[0].length).trim())
			: "",
		...(target ? { target } : {}),
	};
}

export async function createTextFile(
	text: string,
	requested: string | undefined,
	defaultFolder: string,
	signal: AbortSignal,
) {
	signal.throwIfAborted();
	const reference = requested?.trim() || "";
	const absolute = isAbsolute(reference);
	if (
		/^(?:\\\\|\/\/)/u.test(reference) ||
		(!absolute && /[/\\]/u.test(reference))
	)
		throw new Error("Укажите имя TXT или полный путь к локальной папке.");
	const base = reference ? basename(reference) : "Заметка";
	const extension = extname(base).toLowerCase();
	if (
		(extension && extension !== ".txt") ||
		!base ||
		/[<>:"/\\|?*\p{Cc}]/u.test(base) ||
		/[. ]$/u.test(base) ||
		/^(?:con|prn|aux|nul|com[1-9¹²³]|lpt[1-9¹²³])(?:\.|$)/iu.test(base) ||
		/^api(?:\.txt)?$/iu.test(base)
	)
		throw new Error("Укажите допустимое имя текстового файла .txt.");
	const directory = absolute ? dirname(reference) : defaultFolder;
	if (!absolute) await mkdir(directory, { recursive: true });
	const folder = await realpath(directory).catch(() => undefined);
	if (!folder || /^(?:\\\\|\/\/)/u.test(folder))
		throw new Error("Указанная локальная папка недоступна.");
	for (let index = 1; index <= (reference ? 1 : 100); index++) {
		signal.throwIfAborted();
		const name = extension
			? base
			: `${base}${index === 1 ? "" : ` (${index})`}.txt`;
		const path = join(folder, name);
		const file = await open(path, "wx").catch(
			(error: NodeJS.ErrnoException) => {
				if (error.code === "EEXIST") return;
				throw error;
			},
		);
		if (!file) continue;
		try {
			await file.writeFile(text, { encoding: "utf8", signal });
			await file.close();
		} catch (error) {
			await file.close().catch(() => {});
			await unlink(path).catch(() => {});
			throw error;
		}
		return path;
	}
	throw new Error("Файл с таким именем уже существует. Укажите другое имя.");
}
