import {
	app,
	BrowserWindow,
	dialog,
	globalShortcut,
	ipcMain,
	Menu,
	nativeImage,
	Tray,
	shell,
	session,
	Notification,
} from "electron";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { writeFileSync, existsSync, readFileSync } from "node:fs";
import { randomUUID } from "node:crypto";
import { openStore } from "./store.js";
import { updateSettings } from "./settings.js";
import { chat, config, speak, transcript } from "./providers.js";
import type { Message } from "../shared/types.js";
import {
	executeTool,
	localCommand,
	toolSchema,
	type ToolCall,
} from "./tools.js";

if (!app.requestSingleInstanceLock()) app.quit();
else
	app.whenReady().then(() => {
		app.setAppUserModelId("io.jarvisascii.desktop");
		const root = app.getAppPath(),
			folder = app.getPath("userData");
		const db = openStore(join(folder, "assistant.sqlite"));
		const project = app.isPackaged ? folder : root;
		const getConfig = () =>
			config(
				folder,
				project,
				db.read("credentialFile", join(project, "api.txt")),
			);
		const page = pathToFileURL(join(root, "ui/index.html")).href;
		const [x, y] = db.read<number[]>("position", []);
		const win = new BrowserWindow({
			width: 350,
			height: 456,
			x,
			y,
			show: false,
			frame: false,
			resizable: false,
			backgroundColor: "#080808",
			alwaysOnTop: db.settings().alwaysOnTop,
			webPreferences: {
				preload: join(root, "ui/preload.cjs"),
				sandbox: true,
				contextIsolation: true,
				nodeIntegration: false,
			},
		});
		win.webContents.setWindowOpenHandler(() => ({ action: "deny" }));
		win.webContents.on("will-navigate", (event) => event.preventDefault());
		session.defaultSession.setPermissionRequestHandler(
			(wc, permission, callback, details) =>
				callback(
					wc === win.webContents &&
						wc.getURL() === page &&
						permission === "media" &&
						"mediaTypes" in details &&
						details.mediaTypes?.every((type) => type === "audio") === true,
				),
		);
		const show = () => {
			win.show();
			win.focus();
		};
		const pixels = Buffer.alloc(16 * 16 * 4);
		for (let y = 0; y < 16; y++)
			for (let x = 0; x < 16; x++) {
				const r = Math.hypot(x - 7.5, y - 7.5);
				if (r < 7 && (r > 5 || r < 2))
					pixels.fill(255, (y * 16 + x) * 4, (y * 16 + x + 1) * 4);
			}
		const tray = new Tray(
			nativeImage.createFromBitmap(pixels, { width: 16, height: 16 }),
		);
		let quitting = false;
		tray.setContextMenu(
			Menu.buildFromTemplate([
				{ label: "Открыть", click: show },
				{ label: "Выход", click: () => app.quit() },
			]),
		);
		tray.on("click", show);
		app.on("before-quit", () => {
			quitting = true;
		});
		win.on("close", (e) => {
			if (!quitting) {
				e.preventDefault();
				win.hide();
			}
		});
		win.on("moved", () => db.write("position", win.getPosition()));
		app.on("second-instance", show);
		const shortcut = globalShortcut.register(
			"CommandOrControl+Alt+Space",
			() => {
				show();
				win.webContents.send("shortcut");
			},
		);
		function apply() {
			const s = db.settings();
			win.setTitle(s.name);
			tray.setToolTip(s.name);
			win.setAlwaysOnTop(s.alwaysOnTop);
			const width = { regular: 350, compact: 320, large: 420 }[s.size];
			win.setSize(width, Math.round(width * 1.3));
		}
		apply();
		const active = new Map<string, AbortController>();
		const timer = setInterval(() => {
			const settings = db.settings();
			if (settings.dnd) return;
			for (const reminder of db.reminders()) {
				if (reminder.due > Date.now()) break;
				if (settings.notifications && Notification.isSupported())
					new Notification({
						title: settings.name,
						body: reminder.text,
					}).show();
				win.webContents.send("reminder", reminder.text);
				db.dismiss(reminder.id);
			}
		}, 1000);
		async function job<T>(id: string, fn: (s: AbortSignal) => Promise<T>) {
			const ctl = new AbortController();
			active.set(id, ctl);
			try {
				return await fn(ctl.signal);
			} finally {
				active.delete(id);
			}
		}
		function handle<A extends unknown[], R>(
			name: string,
			fn: (...args: A) => R,
		) {
			ipcMain.handle(name, (event, ...args) => {
				if (event.senderFrame?.url !== page || event.sender !== win.webContents)
					throw new Error("Недоступно.");
				return fn(...(args as A));
			});
		}
		handle("initial", () => ({
			settings: db.settings(),
			history: db.history(),
			memories: db.memories(),
			fish: Boolean(getConfig().fish),
			shortcut,
		}));
		handle("voiceAvailable", () => Boolean(getConfig().fish));
		handle(
			"readyAudio",
			() => Uint8Array.from(readFileSync(join(root, "ui/ready.mp3"))).buffer,
		);
		handle("settings", (patch: unknown) => {
			const s = updateSettings(db.settings(), patch);
			if (s.autostart !== db.settings().autostart)
				app.setLoginItemSettings({ openAtLogin: s.autostart });
			db.write("settings", s);
			apply();
			return s;
		});
		handle("hide", () => win.hide());
		handle("connect", async () => {
			const pick = await dialog.showOpenDialog(win, {
				title: "Подключить локальный файл ключей",
				properties: ["openFile"],
				filters: [{ name: "Файл API", extensions: ["txt"] }],
			});
			if (pick.canceled) return "";
			const file = pick.filePaths[0],
				candidate = config(folder, project, file);
			if (!candidate.fish && !candidate.key)
				throw new Error("В файле не найдены настройки API.");
			const services = [
				candidate.fish ? "Fish Audio" : "",
				candidate.base ? new URL(candidate.base).hostname : "",
			]
				.filter(Boolean)
				.join(", ");
			db.write("credentialFile", file);
			return services;
		});
		handle("config", async () => {
			const file = join(folder, ".env");
			if (!existsSync(file))
				writeFileSync(
					file,
					"FISH_API_KEY=\nFISH_VOICE_ID=\nLLM_BASE_URL=\nLLM_API_KEY=\nLLM_MODEL=\n",
				);
			const error = await shell.openPath(folder);
			if (error) throw new Error(error);
		});
		handle("clear", async (all: boolean = false) => {
			if (all && db.settings().autostart)
				app.setLoginItemSettings({ openAtLogin: false });
			db.clear(all);
			apply();
			return true;
		});
		handle("cancel", (id: string) => active.get(id)?.abort());
		handle("asr", (id: string, bytes: ArrayBuffer) =>
			job(id, (signal) => transcript(getConfig(), bytes, signal)),
		);
		handle("tts", (id: string, text: string) =>
			job(id, (signal) =>
				speak(getConfig(), db.settings(), text.slice(0, 8000), signal),
			),
		);
		handle("ask", (id: string, input: string) =>
			job(id, async (signal) => {
				const text = input.trim().slice(0, 8000),
					s = db.settings();
				if (!text) throw new Error("Введите сообщение.");
				const q = text
					.toLowerCase()
					.replace(/[?!.]+$/u, "")
					.trim();
				let reply: string,
					usedTool = false,
					spoken = "Готово.";
				const callTool = async (call: ToolCall) => {
					usedTool = true;
					win.webContents.send("tool", id, call.action);
					const output = await executeTool(db, call, signal);
					if (
						[
							"open_site",
							"web_search",
							"play_video",
							"open_app",
							"volume",
							"timer",
							"note",
							"clipboard_write",
							"clock",
						].includes(call.action)
					)
						spoken = output.text;
					else if (call.action === "clipboard_read")
						spoken = "Буфер обмена выведен в диалог.";
					return output;
				};
				const runChat = (
					attachment?: Awaited<ReturnType<typeof executeTool>>,
				) =>
					chat(
						getConfig(),
						s,
						db.history(16, true),
						s.memoryEnabled
							? db
									.memories()
									.slice(0, 20)
									.map((m) => m.text)
							: [],
						text,
						signal,
						(value) => win.webContents.send("delta", id, value),
						attachment ? undefined : { schema: toolSchema, run: callTool },
						attachment,
					);
				const command = localCommand(text);
				if (/^(который час|сколько времени|what time is it|time)$/u.test(q))
					reply = new Date().toLocaleTimeString(
						/[а-я]/i.test(q) ? "ru-RU" : "en-US",
						{ hour: "2-digit", minute: "2-digit" },
					);
				else if (
					/^(как тебя зовут|назови свое имя|назови своё имя|what is your name|what's your name)$/u.test(
						q,
					)
				)
					reply = /[а-я]/i.test(q)
						? `Меня зовут ${s.name}.`
						: `My name is ${s.name}.`;
				else if (
					/^(какая сегодня дата|какое сегодня число|today.s date)$/u.test(q)
				)
					reply = new Date().toLocaleDateString(
						/[а-я]/i.test(q) ? "ru-RU" : "en-US",
						{ dateStyle: "full" },
					);
				else if (/^(запомни|remember)\s+/iu.test(text) && s.memoryEnabled) {
					db.remember(text.replace(/^\S+\s+/u, ""));
					reply = "Сохранено в памяти.";
				} else if (command) {
					const output = await callTool(command);
					reply = output.analyze ? await runChat(output) : output.text;
				} else reply = await runChat();
				signal.throwIfAborted();
				const make = (role: Message["role"], text: string): Message => ({
					id: randomUUID(),
					role,
					text,
					at: Date.now(),
				});
				const user = make("user", text),
					answer = make("assistant", reply);
				db.addExchange(user, answer, usedTool);
				return { user, answer, local: usedTool, spoken };
			}),
		);
		handle("forget", (id: string) => {
			db.forget(id);
			return db.memories();
		});
		win.once("ready-to-show", show);
		void win.loadURL(page);
		app.on("will-quit", () => {
			clearInterval(timer);
			active.forEach((c) => {
				c.abort();
			});
			globalShortcut.unregisterAll();
			db.close();
		});
	});
