import {
	app,
	BrowserWindow,
	dialog,
	globalShortcut,
	ipcMain,
	Menu,
	nativeImage,
	Notification,
	session,
	shell,
	Tray,
} from "electron";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { basename, join } from "node:path";
import { randomUUID } from "node:crypto";
import { pathToFileURL } from "node:url";
import { productName } from "../shared/brand.js";
import {
	apiSummary,
	updateProtectedApis,
	withProtectedApis,
	type ProtectedApis,
} from "./api-configuration.js";
import { answer } from "./assistant.js";
import { AssistantBrowser } from "./browser.js";
import { documentExtensions, readDocument } from "./documents.js";
import type { StepProgress, ToolResult } from "./harness.js";
import { LocalModel } from "./local-model.js";
import {
	config,
	prepareModel,
	recognitionAvailable,
	speak,
	transcript,
	type Config,
} from "./providers.js";
import { Journal, Jobs } from "./runtime.js";
import { updateSettings } from "./settings.js";
import { openStore } from "./store.js";
import { executeTool } from "./tools.js";
import { WidgetWindow, widgetBounds } from "./widget-window.js";

// Keep the Windows identity shared with earlier installers.
const appId = "io.jarvisascii.desktop";

function start() {
	app.setAppUserModelId(appId);
	const root = app.getAppPath(),
		folder = app.getPath("userData");
	mkdirSync(folder, { recursive: true });
	const journal = new Journal(folder);
	const jobs = new Jobs(journal);
	const db = openStore(join(folder, "assistant.sqlite"));
	const localData = process.env.LOCALAPPDATA || app.getPath("appData");
	let localFolder = join(localData, productName, "local-model");
	let localModel = new LocalModel(localFolder);
	if (!localModel.available) {
		const previousFolder = join(localData, "Assistant", "local-model");
		const previousModel = new LocalModel(previousFolder);
		if (previousModel.available) {
			localFolder = previousFolder;
			localModel = previousModel;
		}
	}
	const icon = nativeImage.createFromPath(join(root, "ui/assistant-small.png"));
	const installedIcon = join(process.resourcesPath, "invoke.ico");
	const appDetails = {
		appId,
		appIconPath:
			app.isPackaged && existsSync(installedIcon)
				? installedIcon
				: join(root, "build/icon.ico"),
		relaunchDisplayName: productName,
		relaunchCommand: app.isPackaged
			? `"${process.execPath}"`
			: `"${process.execPath}" "${root}"`,
	};
	const browser = new AssistantBrowser(root, icon, appDetails);
	let settings = db.settings();
	if (
		app.isPackaged &&
		settings.autostart &&
		!app.getLoginItemSettings().openAtLogin
	)
		app.setLoginItemSettings({ openAtLogin: true });
	let protectedApis = db.read<ProtectedApis>("protectedApis", {}) ?? {};
	const project = app.isPackaged ? folder : root;
	const credentialFile = () => {
		const fallback = join(project, "api.txt");
		const stored = db.read("credentialFile", fallback);
		return typeof stored === "string" && stored ? stored : fallback;
	};
	const protectedFiles = () => [
		credentialFile(),
		join(folder, ".env"),
		join(project, ".env"),
		join(folder, "assistant.sqlite"),
	];
	let cached: Config | undefined,
		cachedUntil = 0;
	const fileConfig = () => config(folder, project, credentialFile());
	const getConfig = () => {
		if (!cached || Date.now() >= cachedUntil) {
			cached = withProtectedApis(fileConfig(), protectedApis);
			cachedUntil = Date.now() + 2500;
		}
		return cached;
	};
	const canRecognize = () => {
		try {
			return recognitionAvailable(getConfig(), settings.asrProvider);
		} catch {
			journal.write("config.unavailable");
			return false;
		}
	};
	const connectionStatus = () => {
		try {
			return {
				...apiSummary(getConfig(), protectedApis),
				local: localModel.available,
				vision: localModel.visionAvailable,
			};
		} catch {
			return {
				...apiSummary({}, protectedApis),
				local: localModel.available,
				vision: localModel.visionAvailable,
			};
		}
	};
	const warmModel = () => {
		if (settings.modelMode === "local") return;
		try {
			prepareModel(getConfig(), settings);
		} catch {
			journal.write("config.unavailable");
		}
	};
	const page = pathToFileURL(join(root, "ui/index.html")).href;
	const win = new BrowserWindow({
		...widgetBounds(settings.size, db.read<number[]>("position", [])),
		show: false,
		frame: false,
		resizable: false,
		title: productName,
		icon,
		backgroundColor: "#080808",
		alwaysOnTop: settings.alwaysOnTop,
		webPreferences: {
			backgroundThrottling: false,
			preload: join(root, "ui/preload.cjs"),
			sandbox: true,
			contextIsolation: true,
			nodeIntegration: false,
		},
	});
	if (process.platform === "win32") {
		win.setIcon(icon);
		win.setAppDetails(appDetails);
	}
	const placement = new WidgetWindow(
		win,
		(bounds) => db.write("position", [bounds.x, bounds.y]),
		() => settings,
	);
	const tray = new Tray(icon.resize({ width: 24 }));
	let quitting = false,
		clearing = false,
		recovery: NodeJS.Timeout | undefined;
	let lastRecovery = -Infinity,
		recoveryAttempts = 0,
		recoveringBlocked = false;
	function send(channel: string, ...args: unknown[]) {
		if (!quitting && !win.isDestroyed() && !win.webContents.isDestroyed())
			win.webContents.send(channel, ...args);
	}
	function apply() {
		win.setAlwaysOnTop(settings.alwaysOnTop);
		placement.apply(settings.autoMove);
		tray.setToolTip(`${productName} · ${settings.name}`);
	}
	function show() {
		if (quitting) return;
		if (recoveringBlocked) {
			recoveringBlocked = false;
			recoveryAttempts = 0;
			lastRecovery = -Infinity;
			loadView();
		}
		if (win.isMinimized()) win.restore();
		win.show();
		win.focus();
	}
	function restoreView(reason: string) {
		jobs.cancel();
		journal.write("renderer.stopped", { reason });
		if (quitting || recovery !== undefined) return;
		if (performance.now() - lastRecovery > 60_000) recoveryAttempts = 0;
		if (recoveryAttempts >= 2) {
			recoveringBlocked = true;
			if (Notification.isSupported())
				new Notification({
					title: settings.name,
					body: "Нажми значок в трее, чтобы открыть окно заново.",
				}).show();
			return;
		}
		recoveryAttempts++;
		lastRecovery = performance.now();
		recovery = setTimeout(() => {
			recovery = undefined;
			if (!quitting && !win.isDestroyed()) loadView();
		}, 250);
	}
	function loadView() {
		void win.loadURL(page).catch(() => restoreView("load_failed"));
	}
	win.webContents.setWindowOpenHandler(() => ({ action: "deny" }));
	win.webContents.on("will-navigate", (event) => event.preventDefault());
	win.webContents.on("render-process-gone", (_, details) =>
		restoreView(details.reason),
	);
	win.webContents.on("did-start-loading", () => jobs.cancel());
	session.defaultSession.setPermissionRequestHandler(
		(wc, permission, callback, details) =>
			callback(
				wc === win.webContents &&
					wc.getURL() === page &&
					permission === "media" &&
					"mediaTypes" in details &&
					details.mediaTypes?.length === 1 &&
					details.mediaTypes[0] === "audio",
			),
	);
	const visible = () => win.isVisible() && !win.isMinimized();
	const publishVisibility = () => send("visibility", visible());
	win.on("show", publishVisibility);
	win.on("hide", publishVisibility);
	win.on("minimize", publishVisibility);
	win.on("restore", publishVisibility);
	win.on("close", (event) => {
		if (quitting) return;
		event.preventDefault();
		win.hide();
	});
	tray.setContextMenu(
		Menu.buildFromTemplate([
			{ label: "Открыть", click: show },
			{ label: "Выход", click: () => app.quit() },
		]),
	);
	tray.on("click", show);
	app.on("second-instance", show);
	const shortcut = globalShortcut.register("CommandOrControl+Alt+Space", () => {
		show();
		send("shortcut");
	});
	const timer = setInterval(() => {
		if (settings.dnd) return;
		for (const reminder of db.reminders(Date.now())) {
			if (settings.notifications && Notification.isSupported())
				new Notification({ title: settings.name, body: reminder.text }).show();
			send("reminder", reminder.text);
			db.dismiss(reminder.id);
		}
	}, 1000);
	function handle<A extends unknown[], R>(name: string, fn: (...args: A) => R) {
		ipcMain.handle(name, (event, ...args) => {
			if (
				quitting ||
				event.sender !== win.webContents ||
				event.senderFrame?.parent !== null ||
				event.senderFrame?.url !== page
			)
				throw new Error("Недоступно.");
			return fn(...(args as A));
		});
	}
	const audioCache = new Map<string, ArrayBuffer>();
	const fileChoices = new Map<string, string>();
	handle("initial", () => {
		const connection = connectionStatus();
		return {
			visible: visible(),
			settings,
			history: db.history(),
			memories: db.memories(),
			fish: connection.fish,
			connection,
			shortcut,
		};
	});
	handle("older", (before: string) =>
		typeof before === "string" ? db.older(before) : [],
	);
	handle("voiceAvailable", canRecognize);
	handle("connection", connectionStatus);
	handle("attachFile", async () => {
		const choice = await dialog.showOpenDialog(win, {
			title: `Выберите файл для ${productName}`,
			properties: ["openFile"],
			filters: [
				{ name: "Документы и изображения", extensions: documentExtensions },
			],
		});
		if (choice.canceled || quitting || !choice.filePaths[0]) return null;
		const path = choice.filePaths[0];
		const id = randomUUID();
		if (fileChoices.size > 3) fileChoices.clear();
		fileChoices.set(id, path);
		return { id, name: basename(path) };
	});
	handle("detachFile", (id: unknown) => {
		if (typeof id === "string") fileChoices.delete(id);
	});
	handle("localFolder", async () => {
		mkdirSync(localFolder, { recursive: true });
		if (await shell.openPath(localFolder))
			throw new Error("Не удалось открыть папку модели.");
	});
	handle("reduceMotion", (value: unknown) => {
		placement.reduceMotion = value === true;
	});
	handle(
		"readyAudio",
		() => Uint8Array.from(readFileSync(join(root, "ui/ready.mp3"))).buffer,
	);
	handle("settings", (patch: unknown, apiPatch?: unknown) => {
		const next = updateSettings(settings, patch);
		const nextApis =
			apiPatch === undefined
				? undefined
				: updateProtectedApis(protectedApis, apiPatch, fileConfig());
		if (next.autostart !== settings.autostart)
			app.setLoginItemSettings({ openAtLogin: next.autostart });
		db.savePreferences(next, nextApis);
		settings = next;
		if (nextApis) {
			protectedApis = nextApis;
			cachedUntil = 0;
			audioCache.clear();
			warmModel();
		}
		apply();
		return settings;
	});
	handle("hide", () => win.hide());
	handle("reveal", () => {
		const hidden = !visible();
		if (win.isMinimized()) win.restore();
		if (!win.isVisible()) win.showInactive();
		win.moveTop();
		if (hidden) placement.avoidPointer();
	});
	handle("connect", async () => {
		const pick = await dialog.showOpenDialog(win, {
			title: "Подключить файл с ключами",
			properties: ["openFile"],
			filters: [{ name: "Файл API", extensions: ["txt"] }],
		});
		if (pick.canceled || quitting) return "";
		const file = pick.filePaths[0],
			candidate = config(folder, project, file);
		if (!candidate.fish && !(candidate.base && candidate.key))
			throw new Error("В файле не найдены настройки API.");
		const services = [
			candidate.fish ? "Fish Audio" : "",
			candidate.base && URL.canParse(candidate.base)
				? new URL(candidate.base).hostname
				: "",
		]
			.filter(Boolean)
			.join(", ");
		db.write("credentialFile", file);
		cachedUntil = 0;
		audioCache.clear();
		warmModel();
		return services;
	});
	handle("config", async () => {
		try {
			writeFileSync(
				join(folder, ".env"),
				"FISH_API_KEY=\nFISH_VOICE_ID=\nLLM_BASE_URL=\nLLM_API_KEY=\nLLM_MODEL=\n",
				{ flag: "wx" },
			);
		} catch (error) {
			if ((error as NodeJS.ErrnoException).code !== "EEXIST") throw error;
		}
		if (await shell.openPath(folder))
			throw new Error("Не удалось открыть папку настроек.");
	});
	handle("diagnostics", async () => {
		journal.write("diagnostics.open");
		await journal.flush();
		if (await shell.openPath(journal.path))
			throw new Error("Не удалось открыть журнал.");
	});
	handle("clear", async (all: unknown) => {
		if (clearing) return false;
		clearing = true;
		jobs.cancel();
		try {
			await jobs.drain();
			if (quitting) return false;
			if (all === true && settings.autostart)
				app.setLoginItemSettings({ openAtLogin: false });
			db.clear(all === true);
			if (all === true) {
				protectedApis = {};
				fileChoices.clear();
			}
			audioCache.clear();
			cachedUntil = 0;
			settings = db.settings();
			apply();
			return true;
		} finally {
			clearing = false;
		}
	});
	handle("cancel", (id: string) => {
		if (typeof id === "string") jobs.cancel(id);
	});
	handle("asr", (id: string, bytes: ArrayBuffer) =>
		jobs.run("asr", id, (signal) => {
			if (!(bytes instanceof ArrayBuffer))
				throw new Error("Некорректный звук.");
			return transcript(getConfig(), bytes, signal, settings);
		}),
	);
	handle("tts", (id: string, input: string) =>
		jobs.run("tts", id, async (signal) => {
			if (typeof input !== "string" || !input.trim())
				throw new Error("Нужен текст для озвучивания.");
			const text = input.slice(0, 8000),
				voice = settings,
				credentials = getConfig();
			const key = JSON.stringify([
				voice.voiceId || credentials.voice,
				voice.speed,
				text,
			]);
			const previous = audioCache.get(key);
			if (previous && credentials.fish) return previous;
			const bytes = await speak(credentials, voice, text, signal);
			signal.throwIfAborted();
			if (text.length <= 180 && bytes.byteLength <= 160_000) {
				audioCache.set(key, bytes);
				if (audioCache.size > 16)
					audioCache.delete(audioCache.keys().next().value ?? "");
			}
			return bytes;
		}),
	);
	handle("ask", (id: string, input: string, fileId?: unknown) =>
		jobs.run("ask", id, async (signal) => {
			if (clearing || typeof input !== "string")
				throw new Error("Запрос недоступен.");
			const trace = randomUUID().slice(0, 8);
			const local = localModel.available ? localModel.turn(signal) : undefined;
			const progress = (step: StepProgress) => {
				journal.write("tool", {
					trace,
					action: step.action,
					index: step.index,
					phase: step.phase,
					status: step.status ?? "",
				});
				send("tool", id, step);
			};
			try {
				let attached: ToolResult | undefined;
				if (fileId !== undefined && fileId !== null) {
					const path =
						typeof fileId === "string" ? fileChoices.get(fileId) : undefined;
					if (!path || typeof fileId !== "string")
						throw new Error("Приложите файл ещё раз.");
					fileChoices.delete(fileId);
					const step = { action: "read_document" as const, index: 1, total: 1 };
					progress({ ...step, phase: "running" });
					try {
						attached = await readDocument(path, protectedFiles(), signal);
						progress({ ...step, phase: "settled", status: "verified" });
					} catch (error) {
						if (!signal.aborted) progress({ ...step, phase: "failed" });
						throw error;
					}
				}
				return await answer(
					db,
					getConfig,
					input,
					signal,
					(call, stepSignal) => {
						return executeTool(db, call, stepSignal, {
							move: (position, monitor, abort) =>
								placement.move(position, monitor, abort),
							protectedFiles: protectedFiles(),
							browser: (action, argument, abort, target) =>
								browser.execute(action, argument, abort, target),
						});
					},
					{
						delta: (value) => send("delta", id, value),
						route: (route, early) => {
							journal.write("model.route", { trace, route });
							send("route", id, route, early);
						},
						progress,
					},
					local,
					attached,
				);
			} finally {
				await local?.close();
			}
		}),
	);
	handle("forget", (id: string) => {
		if (typeof id === "string") db.forget(id);
		return db.memories();
	});
	apply();
	journal.write("startup", { version: app.getVersion() });
	win.once("ready-to-show", () => {
		show();
		warmModel();
	});
	loadView();
	app.on("before-quit", () => {
		quitting = true;
		browser.close();
		localModel.stop();
	});
	app.on("will-quit", () => {
		clearTimeout(recovery);
		clearInterval(timer);
		jobs.cancel();
		placement.dispose();
		globalShortcut.unregisterAll();
		db.close();
	});
}

const appData = app.getPath("appData");
if (app.getPath("userData") === join(appData, app.getName())) {
	const previousProfile = join(appData, "Jarvis ASCII");
	const profile = existsSync(join(previousProfile, "assistant.sqlite"))
		? previousProfile
		: join(appData, productName);
	mkdirSync(profile, { recursive: true });
	app.setPath("userData", profile);
}
app.setName(productName);
if (!app.requestSingleInstanceLock()) app.quit();
else
	void app
		.whenReady()
		.then(start)
		.catch(() => {
			dialog.showErrorBox(
				productName,
				`Не удалось открыть профиль ${productName}. Проверьте доступ к папке данных приложения.`,
			);
			app.quit();
		});
