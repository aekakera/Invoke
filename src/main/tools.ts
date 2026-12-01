import {
	type BrowserWindow,
	clipboard,
	desktopCapturer,
	dialog,
	shell,
} from "electron";
import { execFile } from "node:child_process";
import { basename, join } from "node:path";
import { cpus, freemem, platform, release, totalmem } from "node:os";
import { opendir, readFile, stat, writeFile } from "node:fs/promises";
import type { Store } from "./store.js";

export const actions = [
	"open_app",
	"open_site",
	"web_search",
	"find_file",
	"read_document",
	"note",
	"clipboard_read",
	"clipboard_write",
	"volume",
	"clock",
	"timer",
	"system_info",
	"screenshot",
	"analyze_screen",
] as const;
export type ToolAction = (typeof actions)[number];
export interface ToolResult {
	text: string;
	analyze?: boolean;
	image?: string;
}
export interface ToolCall {
	action: ToolAction;
	argument: string;
	seconds?: number;
}
export const toolSchema = {
	type: "function",
	function: {
		name: "desktop_action",
		description:
			"Run one desktop action requested by the user. For timer give seconds and reminder text. Apps: calculator, notepad. Volume: up, down, mute. For files the user selects or approves the location. Use analyze_screen only for explicit screen questions.",
		parameters: {
			type: "object",
			properties: {
				action: { type: "string", enum: actions },
				argument: { type: "string" },
				seconds: { type: "integer" },
			},
			required: ["action", "argument"],
			additionalProperties: false,
		},
	},
};

export function localCommand(text: string): ToolCall | undefined {
	const command = text.trim().replace(/[?!.]+$/u, "");
	const commands: [RegExp, ToolAction, string?][] = [
		[
			/^(?:который час|сколько времени|what time is it|time)$/iu,
			"clock",
			"time",
		],
		[
			/^(?:какая сегодня дата|какое сегодня число|today.s date)$/iu,
			"clock",
			"date",
		],
		[/^(?:системная информация|system info)$/iu, "system_info"],
		[/^(?:сделай скриншот|скриншот|take a screenshot)$/iu, "screenshot"],
		[/^(?:прочитай документ|read document)$/iu, "read_document"],
		[/^(?:что на экране|analyze screen)$/iu, "analyze_screen"],
		[/^(?:открой калькулятор|open calculator)$/iu, "open_app", "calculator"],
		[/^(?:открой блокнот|open notepad)$/iu, "open_app", "notepad"],
		[/^(?:громче|volume up)$/iu, "volume", "up"],
		[/^(?:тише|volume down)$/iu, "volume", "down"],
		[/^(?:выключи звук|toggle mute)$/iu, "volume", "mute"],
		[/^(?:прочитай буфер обмена|read clipboard)$/iu, "clipboard_read"],
		[/^(?:скопируй|copy)\s+(.+)$/isu, "clipboard_write"],
		[/^(?:заметка|note)\s+(.+)$/isu, "note"],
		[/^(?:найди файл|find file)\s+(.+)$/isu, "find_file"],
		[/^(?:найди в интернете|search web)\s+(.+)$/isu, "web_search"],
		[/^(?:открой сайт|open site)\s+(.+)$/isu, "open_site"],
	];
	for (const [pattern, action, arg] of commands) {
		const match = command.match(pattern);
		if (match) return { action, argument: arg ?? match[1] ?? "" };
	}
	const timer = command.match(
		/^(?:таймер|напомни через|timer)\s+(\d+)\s*(сек\S*|мин\S*|час\S*|second\S*|minute\S*|hour\S*)\s*(.*)$/iu,
	);
	if (timer)
		return {
			action: "timer",
			seconds:
				Number(timer[1]) *
				(/^(час|hour)/iu.test(timer[2])
					? 3600
					: /^(мин|minute)/iu.test(timer[2])
						? 60
						: 1),
			argument: timer[3] || "Время вышло",
		};
}

export async function executeTool(
	win: BrowserWindow,
	db: Store,
	call: ToolCall,
	signal: AbortSignal,
): Promise<ToolResult> {
	if (!actions.includes(call.action) || typeof call.argument !== "string")
		throw new Error("Неизвестная команда.");
	const arg = call.argument.trim().slice(0, 4000);
	const confirm = async (message: string, detail = "") => {
		const answer = await dialog.showMessageBox(win, {
			type: "question",
			message,
			detail,
			buttons: ["Отмена", "Разрешить"],
			defaultId: 0,
			cancelId: 0,
		});
		signal.throwIfAborted();
		if (answer.response !== 1) throw new Error("Действие отменено.");
	};
	signal.throwIfAborted();
	switch (call.action) {
		case "clock":
			return {
				text:
					arg === "date"
						? new Date().toLocaleDateString(undefined, { dateStyle: "full" })
						: new Date().toLocaleTimeString(undefined, {
								hour: "2-digit",
								minute: "2-digit",
							}),
			};
		case "system_info":
			return {
				text: [
					`${platform()} ${release()}`,
					cpus()[0]?.model,
					`Свободно ${(freemem() / 2 ** 30).toFixed(1)} из ${(totalmem() / 2 ** 30).toFixed(1)} ГБ ОЗУ`,
				].join("\n"),
			};
		case "open_app": {
			const apps: Record<string, string> = {
				calculator: "calc.exe",
				notepad: "notepad.exe",
			};
			if (process.platform !== "win32" || !Object.hasOwn(apps, arg))
				throw new Error(
					"Доступные приложения Windows — калькулятор и блокнот.",
				);
			const error = await shell.openPath(
				join(process.env.SystemRoot || "C:\\Windows", "System32", apps[arg]),
			);
			if (error) throw new Error("Не удалось запустить приложение.");
			return { text: "Приложение открыто." };
		}
		case "web_search":
		case "open_site": {
			const url =
				call.action === "web_search"
					? new URL("https://www.google.com/search")
					: new URL(/^https?:\/\//i.test(arg) ? arg : `https://${arg}`);
			if (
				!["https:", "http:"].includes(url.protocol) ||
				url.username ||
				url.password
			)
				throw new Error("Нужен адрес веб-сайта.");
			if (call.action === "web_search") url.searchParams.set("q", arg);
			await confirm("Открыть в браузере?", url.href);
			await shell.openExternal(url.href);
			return { text: "Открыто в браузере." };
		}
		case "timer": {
			const seconds = call.seconds;
			if (
				typeof seconds !== "number" ||
				!Number.isSafeInteger(seconds) ||
				seconds < 1 ||
				seconds > 31_536_000
			)
				throw new Error("Укажите длительность от секунды до года.");
			const due = Date.now() + seconds * 1000;
			db.remind(arg || "Время вышло", due);
			return { text: `Напоминание на ${new Date(due).toLocaleString()}.` };
		}
		case "note":
			db.remember(arg);
			return { text: "Заметка сохранена в разделе «Память»." };
		case "clipboard_read":
			await confirm("Показать текст буфера обмена в локальной истории?");
			return {
				text: (await clipboard.readText()).slice(0, 8000) || "Буфер пуст.",
			};
		case "clipboard_write":
			await confirm("Заменить содержимое буфера обмена?", arg);
			await clipboard.writeText(arg);
			return { text: "Текст скопирован." };
		case "volume": {
			const keys: Record<string, number> = { up: 175, down: 174, mute: 173 };
			if (process.platform !== "win32" || !Object.hasOwn(keys, arg))
				throw new Error(
					"Доступные команды Windows — громче, тише, выключи звук.",
				);
			const script = `Add-Type -Name AudioKey -Namespace Widget -MemberDefinition '[System.Runtime.InteropServices.DllImport("user32.dll")] public static extern void keybd_event(byte k,byte s,uint f,System.UIntPtr e);'; [Widget.AudioKey]::keybd_event(${keys[arg]},0,0,[UIntPtr]::Zero); [Widget.AudioKey]::keybd_event(${keys[arg]},0,2,[UIntPtr]::Zero)`;
			const ps = join(
				process.env.SystemRoot || "C:\\Windows",
				"System32",
				"WindowsPowerShell",
				"v1.0",
				"powershell.exe",
			);
			await new Promise<void>((ok, fail) =>
				execFile(
					ps,
					["-NoProfile", "-NonInteractive", "-Command", script],
					{ windowsHide: true, timeout: 10000, signal },
					(err) =>
						err ? fail(new Error("Не удалось изменить громкость.")) : ok(),
				),
			);
			return { text: "Системная команда громкости выполнена." };
		}
		case "find_file": {
			const picked = await dialog.showOpenDialog(win, {
				title: "Разрешить поиск в папке",
				properties: ["openDirectory"],
			});
			signal.throwIfAborted();
			if (picked.canceled) return { text: "Поиск отменён." };
			const dirs = [picked.filePaths[0]],
				matches: string[] = [];
			let checked = 0;
			while (dirs.length && checked < 10000 && matches.length < 25) {
				const path = dirs.pop();
				if (!path) break;
				try {
					for await (const entry of await opendir(path)) {
						signal.throwIfAborted();
						if (++checked > 10000 || matches.length >= 25) break;
						if (entry.isSymbolicLink() || entry.name.startsWith(".")) continue;
						const child = join(path, entry.name);
						if (entry.isDirectory()) dirs.push(child);
						else if (entry.name.toLowerCase().includes(arg.toLowerCase()))
							matches.push(child);
					}
				} catch {
					signal.throwIfAborted();
				}
			}
			return {
				text: matches.join("\n") || "Совпадений в просмотренных файлах нет.",
			};
		}
		case "read_document": {
			const pick = await dialog.showOpenDialog(win, {
				title: "Выберите текстовый документ",
				properties: ["openFile"],
				filters: [{ name: "Текст", extensions: ["txt", "md", "csv", "json"] }],
			});
			signal.throwIfAborted();
			if (pick.canceled) return { text: "Чтение отменено." };
			const path = pick.filePaths[0];
			if (
				!/\.(txt|md|csv|json)$/i.test(path) ||
				/^api\.txt$/i.test(basename(path)) ||
				(await stat(path)).size > 1024 * 1024
			)
				throw new Error("Выберите текстовый документ до 1 МБ.");
			const content = (await readFile(path, "utf8")).slice(0, 16000);
			await confirm(
				"Передать документ провайдеру диалога для анализа?",
				`${basename(path)} · до 16 000 символов`,
			);
			return { text: content, analyze: true };
		}
		case "analyze_screen":
		case "screenshot": {
			const analyze = call.action === "analyze_screen";
			await confirm(
				analyze
					? "Передать снимок основного экрана провайдеру диалога для анализа?"
					: "Сделать снимок экрана?",
			);
			const [source] = await desktopCapturer.getSources({
				types: ["screen"],
				thumbnailSize: { width: 1600, height: 1000 },
			});
			signal.throwIfAborted();
			if (!source || source.thumbnail.isEmpty())
				throw new Error("Не удалось получить изображение.");
			if (analyze)
				return {
					text: "Содержимое экрана",
					analyze: true,
					image: source.thumbnail.toDataURL(),
				};
			const target = await dialog.showSaveDialog(win, {
				defaultPath: "screenshot.png",
				filters: [{ name: "PNG", extensions: ["png"] }],
			});
			signal.throwIfAborted();
			if (target.canceled || !target.filePath)
				return { text: "Сохранение отменено." };
			await writeFile(target.filePath, source.thumbnail.toPNG());
			return { text: `Снимок сохранён в ${target.filePath}` };
		}
	}
}
