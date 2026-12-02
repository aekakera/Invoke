import { app, clipboard, desktopCapturer, screen, shell } from "electron";
import { join } from "node:path";
import { randomUUID } from "node:crypto";
import { resolveVideo, videoSearch } from "./video.js";
import { cpus, freemem, platform, release, totalmem } from "node:os";
import { mkdir, opendir, writeFile } from "node:fs/promises";
import type { Store } from "./store.js";
import { desktopAction } from "./windows.js";
import type { Placement } from "./window-layout.js";
import type { BrowserAction } from "./browser.js";
import { readDocument, resolveDocument } from "./documents.js";

import { actions, type ToolCall, type ToolResult } from "./harness.js";
export type { ToolCall, ToolResult } from "./harness.js";

export const toolSchema = (allowed: readonly ToolCall["action"][]) => ({
	type: "function",
	function: {
		name: "desktop_action",
		description:
			"Perform a current, explicit request. browser_search uses a search query, browser_read accepts an optional search term, browser_links lists visible links and browser_follow uses an observed link number. play_video takes a topic, a watch link, or an empty string for any video. search_video opens YouTube search. open_site takes a web address. open_app takes a Start menu display name. ui_* and window_* need a named target window, except window_list. ui_click takes its exact control name or #AutomationId. window_state takes minimize, maximize, or restore. move_self moves only the assistant: left, right, top, bottom, top_left, top_right, bottom_left, bottom_right, center, clear, stay or back. Optional target is a 1-based monitor number. timer takes seconds and a reminder.",
		parameters: {
			type: "object",
			properties: {
				action: { type: "string", enum: allowed },
				argument: { type: "string" },
				seconds: { type: "integer" },
				target: { type: "string" },
			},
			required: ["action", "argument"],
			additionalProperties: false,
		},
	},
});

export interface ToolEnvironment {
	move(
		placement: Placement,
		monitor: string | undefined,
		signal: AbortSignal,
	): Promise<string>;
	protectedFiles: string[];
	browser(
		action: BrowserAction,
		argument: string,
		signal: AbortSignal,
	): Promise<ToolResult>;
}

export async function executeTool(
	db: Store,
	call: ToolCall,
	signal: AbortSignal,
	environment: ToolEnvironment,
): Promise<ToolResult> {
	if (!actions.includes(call.action) || typeof call.argument !== "string")
		throw new Error("Неизвестная команда.");
	const arg = call.argument.trim().slice(0, 4000);
	signal.throwIfAborted();
	switch (call.action) {
		case "move_self":
			return {
				text: await environment.move(arg as Placement, call.target, signal),
			};
		case "window_list":
		case "window_focus":
		case "window_state":
		case "ui_inspect":
		case "ui_click":
		case "ui_type":
		case "ui_key":
			return {
				status: ["ui_click", "ui_key", "ui_type"].includes(call.action)
					? "dispatched"
					: "verified",
				text: await desktopAction(
					call.action,
					arg,
					typeof call.target === "string"
						? call.target.trim().slice(0, 200)
						: "",
					signal,
				),
			};
		case "browser_open":
		case "browser_search":
		case "browser_read":
		case "browser_links":
		case "browser_buttons":
		case "browser_click":
		case "browser_follow":
		case "browser_back":
		case "browser_vision":
			return environment.browser(call.action, arg, signal);
		case "play_video": {
			const video = await resolveVideo(arg, signal);
			signal.throwIfAborted();
			await shell.openExternal(video.url);
			return video.fallback
				? {
						status: "fallback",
						text: "Прямую ссылку получить не удалось. Передал браузеру поиск по теме на YouTube.",
					}
				: {
						status: "dispatched",
						text: "Передал браузеру ссылку на ролик YouTube.",
					};
		}
		case "search_video":
			await shell.openExternal(videoSearch(arg).href);
			return {
				status: "dispatched",
				text: "Передал браузеру поиск по теме на YouTube.",
			};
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
			if (arg === "windows_settings" && process.platform === "win32") {
				await shell.openExternal("ms-settings:");
				return {
					status: "dispatched",
					text: "Передал Windows команду открыть параметры.",
				};
			}
			const apps: Record<string, string> = {
				calculator: "calc.exe",
				notepad: "notepad.exe",
				explorer: "../explorer.exe",
			};
			if (!Object.hasOwn(apps, arg))
				return {
					status: "dispatched",
					text: await desktopAction("launch_installed", arg, "", signal),
				};
			if (process.platform !== "win32")
				throw new Error("Запуск приложений доступен в Windows.");
			const error = await shell.openPath(
				join(process.env.SystemRoot || "C:\\Windows", "System32", apps[arg]),
			);
			if (error) throw new Error("Не удалось запустить приложение.");
			return {
				status: "dispatched",
				text: "Передал Windows команду запуска приложения.",
			};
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
				url.password ||
				(call.action === "open_site" &&
					!url.hostname.includes(".") &&
					url.hostname !== "localhost")
			)
				throw new Error("Нужен адрес веб-сайта.");
			if (call.action === "web_search") url.searchParams.set("q", arg);
			signal.throwIfAborted();
			await shell.openExternal(url.href);
			return { status: "dispatched", text: "Передал адрес браузеру." };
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
			return {
				text: (await clipboard.readText()).slice(0, 8000) || "Буфер пуст.",
			};
		case "clipboard_write":
			await clipboard.writeText(arg);
			if ((await clipboard.readText()) !== arg)
				throw new Error("Windows не подтвердила запись в буфер.");
			return { text: "Текст скопирован." };
		case "volume":
			return { text: await desktopAction("volume", arg, "", signal) };
		case "find_file": {
			const dirs = [app.getPath("documents"), app.getPath("desktop")],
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
			const path = await resolveDocument(
				arg,
				[
					app.getPath("documents"),
					app.getPath("desktop"),
					app.getPath("downloads"),
				],
				signal,
			);
			return readDocument(path, environment.protectedFiles, signal);
		}
		case "analyze_screen":
		case "screenshot": {
			const analyze = call.action === "analyze_screen";
			const display = screen.getDisplayNearestPoint(
				screen.getCursorScreenPoint(),
			);
			const sources = await desktopCapturer.getSources({
				types: ["screen"],
				thumbnailSize: { width: 1600, height: 1000 },
			});
			const source =
				sources.find((item) => item.display_id === String(display.id)) ??
				sources[0];
			signal.throwIfAborted();
			if (!source || source.thumbnail.isEmpty())
				throw new Error("Не удалось получить изображение.");
			if (analyze)
				return {
					text: "Монитор под курсором в момент запроса",
					analyze: true,
					image: `data:image/jpeg;base64,${source.thumbnail.toJPEG(88).toString("base64")}`,
					source: { kind: "screen", title: "Снимок монитора" },
				};
			const folder = join(app.getPath("pictures"), app.getName());
			await mkdir(folder, { recursive: true });
			const target = join(folder, `screen-${randomUUID()}.png`);
			signal.throwIfAborted();
			await writeFile(target, source.thumbnail.toPNG(), { flag: "wx" });
			return { text: `Снимок сохранён в ${target}` };
		}
	}
}
