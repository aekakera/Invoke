import {
	BrowserWindow,
	WebContentsView,
	desktopCapturer,
	ipcMain,
	session,
	type AppDetailsOptions,
	type NativeImage,
	type WebContents,
} from "electron";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { productName } from "../shared/brand.js";
import type { ToolCall, ToolResult } from "./harness.js";

export type BrowserAction = Extract<ToolCall["action"], `browser_${string}`>;
interface Link {
	label: string;
	url: string;
}
interface Snapshot {
	title: string;
	url: string;
	text: string;
	links: Link[];
}
interface BrowserSurface {
	window: BrowserWindow;
	contents: WebContents;
	address: string;
	version: number;
	status: number;
}
const toolbarHeight = 48;
const viewChannel = "assistant:browser";

const pageSnapshot = `(() => {
	const candidate = document.querySelector('main, [role="main"], article');
	const root = candidate && (candidate.innerText || '').trim().length > 160 ? candidate : document.body;
	const links = [];
	const seen = new Set();
	for (const anchor of (root?.querySelectorAll('a[href]') ?? [])) {
		const label = (anchor.innerText || anchor.getAttribute('aria-label') || anchor.querySelector('img')?.alt || '').trim();
		if (!label || !anchor.getClientRects().length || seen.has(anchor.href)) continue;
		if (!/^https?:\\/\\//i.test(anchor.href)) continue;
		seen.add(anchor.href);
		links.push({ label: label.slice(0, 170), url: anchor.href.slice(0, 2500) });
		if (links.length === 30) break;
	}
	return { title: document.title.slice(0, 180), url: location.href, text: (root?.innerText || '').trim().slice(0, 48000), links };
})()`;

function webUrl(value: string) {
	const parsed = URL.canParse(value) ? new URL(value) : undefined;
	return parsed &&
		["https:", "http:"].includes(parsed.protocol) &&
		!parsed.username &&
		!parsed.password
		? parsed
		: undefined;
}

export function browserAddress(value: string) {
	const clean = value.trim().replace(/^[«"']|[»"']$/gu, "");
	const parsed = webUrl(/^\w+:\/\//u.test(clean) ? clean : `https://${clean}`);
	if (
		!parsed ||
		clean.length > 2500 ||
		(!parsed.hostname.includes(".") &&
			parsed.hostname !== "localhost" &&
			!parsed.hostname.startsWith("["))
	)
		throw new Error("Укажите адрес сайта, например example.org.");
	return parsed.href;
}

function bounded<T>(
	pending: Promise<T>,
	signal: AbortSignal,
	stop?: () => void,
): Promise<T> {
	return new Promise((resolve, reject) => {
		const abort = () => {
			stop?.();
			reject(signal.reason);
		};
		signal.addEventListener("abort", abort, { once: true });
		void pending
			.then(resolve, reject)
			.finally(() => signal.removeEventListener("abort", abort));
		if (signal.aborted) abort();
	});
}

const singleLine = (text: string) => text.replace(/\s+/gu, " ").trim();

function buttonScript(label: string | null) {
	return `(() => {
		const requested = ${JSON.stringify(label)};
		const clean = value => String(value || '').replace(/\\s+/g,' ').trim();
		const buttons = Array.from(document.querySelectorAll('button, [role="button"], input[type="button"], input[type="submit"]')).flatMap(element => {
			const name = clean(element.getAttribute('aria-label') || element.innerText || element.value || element.title);
			if (!name || element.disabled || element.getAttribute('aria-disabled') === 'true' || !element.getClientRects().length || getComputedStyle(element).visibility !== 'visible') return [];
			return [{ element, name }];
		});
		if (requested === null) return Array.from(new Set(buttons.map(item => item.name.slice(0,120)))).slice(0,24);
		const matches = buttons.filter(item => item.name.toLowerCase() === requested.toLowerCase());
		if (matches.length !== 1) return false;
		matches[0].element.click();
		return true;
	})()`;
}

function fieldScript(edit: { label: string; value: string } | null) {
	return `(() => {
		const edit = ${JSON.stringify(edit)};
		const clean = value => String(value || '').replace(/\\s+/g,' ').trim();
		const fields = Array.from(document.querySelectorAll('input:not([type]),input[type=text],input[type=search],input[type=email],input[type=url],input[type=tel],textarea')).flatMap(element => {
			if (element.disabled || element.readOnly || !element.getClientRects().length || getComputedStyle(element).visibility !== 'visible') return [];
			const labelIds = (element.getAttribute('aria-labelledby') || '').split(/\\s+/g);
			const labelled = labelIds.map(id => document.getElementById(id)?.innerText || '').join(' ');
			const name = clean(element.getAttribute('aria-label') || labelled.trim() || Array.from(element.labels || []).map(label => label.innerText).join(' ').trim() || element.placeholder || element.title);
			return name ? [{ element, name }] : [];
		});
		if (!edit) return Array.from(new Set(fields.map(item => item.name.slice(0,120)))).slice(0,24);
		const matches = fields.filter(item => item.name.toLowerCase() === edit.label.toLowerCase());
		if (matches.length !== 1) return false;
		const field = matches[0].element;
		const prototype = field instanceof HTMLTextAreaElement ? HTMLTextAreaElement.prototype : HTMLInputElement.prototype;
		field.focus();
		Object.getOwnPropertyDescriptor(prototype,'value').set.call(field,edit.value);
		field.dispatchEvent(new Event('input',{bubbles:true,composed:true}));
		return field.isConnected && field.value === edit.value;
	})()`;
}

function scrollScript(direction: "up" | "down") {
	return `(() => {
		const page = document.scrollingElement;
		const multiplier = ${direction === "up" ? -1 : 1};
		let surface = document.elementFromPoint(innerWidth / 2, innerHeight / 2);
		while (surface && surface !== page && !(/auto|scroll/.test(getComputedStyle(surface).overflowY) && surface.scrollHeight > surface.clientHeight)) surface = surface.parentElement;
		surface ||= page;
		if (!surface) return false;
		const before = surface.scrollTop;
		surface.scrollBy({top: multiplier * Math.round(surface.clientHeight * 0.75),behavior:'instant'});
		return surface.scrollTop !== before;
	})()`;
}

function linkAddress(value: string) {
	const url = webUrl(value);
	if (!url) return;
	if (/(?:^|\.)duckduckgo\.com$/u.test(url.hostname) && url.pathname === "/l/")
		return webUrl(url.searchParams.get("uddg") ?? "")?.href;
	return url.href;
}

export class AssistantBrowser {
	private surface?: BrowserSurface;
	private last?: Snapshot & { version: number };
	private readonly toolbar: string;

	constructor(
		private readonly root: string,
		private readonly icon: NativeImage,
		private readonly appDetails: AppDetailsOptions,
	) {
		this.toolbar = pathToFileURL(join(root, "ui/browser.html")).href;
		ipcMain.handle(
			viewChannel,
			async (event, command: unknown, value: unknown) => {
				const browser = this.surface;
				if (
					!browser ||
					event.sender !== browser.window.webContents ||
					event.senderFrame?.url !== this.toolbar ||
					event.senderFrame?.parent !== null
				)
					throw new Error("Недоступно.");
				const signal = AbortSignal.timeout(20000);
				if (command === "go" && typeof value === "string")
					await this.navigate(browserAddress(value), signal);
				else if (command === "back") await this.back(signal);
				else if (command === "reload" && webUrl(browser.contents.getURL()))
					await this.navigate(browser.contents.getURL(), signal);
				else if (command !== "initial")
					throw new Error("Команда браузера недоступна.");
				return this.toolbarState(browser);
			},
		);
	}

	async execute(
		action: BrowserAction,
		argument: string,
		signal: AbortSignal,
		target?: string,
	): Promise<ToolResult> {
		signal.throwIfAborted();
		if (
			action === "browser_fields" ||
			action === "browser_type" ||
			action === "browser_scroll"
		) {
			const browser = this.current();
			this.checkPage(browser);
			const edit =
				action === "browser_type"
					? { label: singleLine(target ?? ""), value: argument }
					: null;
			if (edit && (!edit.label || !edit.value.trim()))
				throw new Error("Укажите название поля и текст для ввода.");
			if (
				action === "browser_scroll" &&
				argument !== "up" &&
				argument !== "down"
			)
				throw new Error("Укажите направление прокрутки.");
			const code =
				action === "browser_scroll"
					? scrollScript(argument === "up" ? "up" : "down")
					: fieldScript(edit);
			const result = await bounded(
				browser.contents.executeJavaScriptInIsolatedWorld(991, [
					{ code },
				]) as Promise<boolean | string[]>,
				AbortSignal.any([signal, AbortSignal.timeout(6000)]),
			);
			if (edit) {
				if (result !== true)
					throw new Error(
						"Не удалось заполнить поле. Укажите точное название одного видимого поля.",
					);
				return { text: `Заполнил поле «${edit.label}».` };
			}
			if (action === "browser_scroll")
				return {
					text: result
						? "Прокрутил страницу."
						: "Дальше в этом направлении прокрутки нет.",
				};
			return {
				text:
					Array.isArray(result) && result.length
						? result.join("\n")
						: "На странице нет видимых текстовых полей.",
			};
		}
		if (action === "browser_buttons" || action === "browser_click") {
			const browser = this.current();
			this.checkPage(browser);
			const clicking = action === "browser_click";
			const label = singleLine(argument);
			const result = await bounded(
				browser.contents.executeJavaScriptInIsolatedWorld(
					991,
					[{ code: buttonScript(clicking ? label : null) }],
					clicking,
				) as Promise<boolean | string[]>,
				AbortSignal.any([signal, AbortSignal.timeout(6000)]),
			);
			if (clicking) {
				if (result !== true)
					throw new Error("Укажите точное название одной видимой кнопки.");
				this.last = undefined;
				return {
					text: `Нажал кнопку «${label}» в браузере.`,
					status: "dispatched",
				};
			}
			return {
				text:
					Array.isArray(result) && result.length
						? result.join("\n")
						: "На странице нет видимых кнопок.",
			};
		}
		if (action === "browser_open") {
			await this.navigate(browserAddress(argument), signal);
			return { text: `Открыл страницу «${this.title()}».` };
		}
		if (action === "browser_search") {
			if (!argument.trim() || argument.length > 500)
				throw new Error("Укажите короткий поисковый запрос.");
			const url = new URL("https://html.duckduckgo.com/html/");
			url.searchParams.set("q", argument);
			await this.navigate(url.href, signal);
			return this.links(await this.observe(signal));
		}
		if (action === "browser_back") {
			await this.back(signal);
			return { text: `Вернулся на страницу «${this.title()}».` };
		}
		if (action === "browser_follow") {
			const browser = this.current();
			const target = argument.trim();
			const indexed = /^\d{1,2}$/u.test(target);
			const previous =
				this.last?.version === browser.version &&
				this.last.url === browser.contents.getURL()
					? this.last
					: undefined;
			if (indexed && !previous)
				throw new Error(
					"Страница изменилась. Попросите показать ссылки перед переходом по номеру.",
				);
			const snapshot = previous ?? (await this.observe(signal));
			const matches = indexed
				? snapshot.links.slice(Math.max(0, Number(target) - 1), Number(target))
				: snapshot.links.filter(
						(link) =>
							singleLine(link.label).toLowerCase() === target.toLowerCase(),
					);
			if (matches.length !== 1)
				throw new Error(
					"Ссылка отсутствует или совпадений несколько. Попросите показать ссылки и назовите номер.",
				);
			await this.navigate(matches[0].url, signal);
			return { text: `Перешёл по ссылке «${matches[0].label}».` };
		}
		const snapshot = await this.observe(signal);
		if (action === "browser_links") return this.links(snapshot);
		const source = {
			kind: "web" as const,
			title: snapshot.title,
			url: snapshot.url,
		};
		if (action === "browser_vision") {
			const browser = this.current();
			const version = browser.version;
			if (browser.window.isMinimized()) browser.window.restore();
			browser.window.show();
			const captureDeadline = AbortSignal.any([
				signal,
				AbortSignal.timeout(5000),
			]);
			let image = await bounded(
				browser.contents.capturePage(undefined, { stayAwake: true }),
				captureDeadline,
			).catch(() => undefined);
			signal.throwIfAborted();
			if (!image || image.isEmpty()) {
				const id = browser.window.getMediaSourceId();
				const windows = await bounded(
					desktopCapturer.getSources({
						types: ["window"],
						thumbnailSize: { width: 1600, height: 1000 },
					}),
					AbortSignal.any([signal, AbortSignal.timeout(7000)]),
				);
				image = windows.find((item) => item.id === id)?.thumbnail;
			}
			if (browser.version !== version)
				throw new Error(
					"Страница изменилась во время съёмки. Повторите команду.",
				);
			if (!image || image.isEmpty())
				throw new Error("Не удалось увидеть страницу в браузере.");
			const { width, height } = image.getSize();
			const prepared =
				Math.max(width, height) > 1600
					? image.resize(width >= height ? { width: 1600 } : { height: 1600 })
					: image;
			return {
				text: "Видимая часть страницы браузера",
				image: `data:image/jpeg;base64,${prepared.toJPEG(86).toString("base64")}`,
				analyze: true,
				source,
			};
		}
		if (!snapshot.text)
			throw new Error(
				"На странице нет видимого текста. Можно попросить описать её изображение.",
			);
		const limit = 17000;
		const at = argument
			? snapshot.text.toLocaleLowerCase().indexOf(argument.toLocaleLowerCase())
			: -1;
		const offset = at < 0 ? 0 : Math.max(0, at - 2400);
		const content = snapshot.text.slice(offset, offset + limit);
		const note =
			offset || snapshot.text.length > limit
				? "\n[Виден фрагмент страницы.]"
				: "";
		return {
			text: `${snapshot.title}\n${snapshot.url}\n\n${content}${note}`,
			analyze: true,
			source,
			links: snapshot.links.slice(0, 24).map(({ label }) => label),
		};
	}

	close() {
		this.surface?.window.destroy();
		this.last = undefined;
	}

	private current() {
		const browser = this.surface;
		if (
			!browser ||
			browser.contents.isDestroyed() ||
			!webUrl(browser.contents.getURL())
		)
			throw new Error(`Сначала откройте страницу в браузере ${productName}.`);
		return browser;
	}

	private title() {
		const browser = this.current();
		return (
			singleLine(browser.contents.getTitle()).slice(0, 160) ||
			new URL(browser.contents.getURL()).hostname
		);
	}

	private toolbarState(browser: BrowserSurface) {
		return {
			address: browser.address,
			back:
				!browser.contents.isDestroyed() &&
				browser.contents.navigationHistory.canGoBack(),
		};
	}

	private open() {
		if (this.surface && !this.surface.window.isDestroyed()) {
			if (this.surface.window.isMinimized()) this.surface.window.restore();
			this.surface.window.show();
			return this.surface;
		}
		const netSession = session.fromPartition("assistant-browser");
		netSession.setPermissionCheckHandler(() => false);
		netSession.setPermissionRequestHandler((_, __, callback) =>
			callback(false),
		);
		const window = new BrowserWindow({
			title: `${productName} · Браузер`,
			icon: this.icon,
			width: 1060,
			height: 760,
			minWidth: 430,
			minHeight: 300,
			backgroundColor: "#151515",
			show: false,
			webPreferences: {
				preload: join(this.root, "ui/browser-preload.cjs"),
				contextIsolation: true,
				sandbox: true,
				nodeIntegration: false,
			},
		});
		if (process.platform === "win32") {
			window.setIcon(this.icon);
			window.setAppDetails(this.appDetails);
		}
		const view = new WebContentsView({
			webPreferences: {
				session: netSession,
				contextIsolation: true,
				sandbox: true,
				nodeIntegration: false,
			},
		});
		const contents = view.webContents;
		const browser = { window, contents, address: "", version: 0, status: 0 };
		this.surface = browser;
		window.contentView.addChildView(view);
		const layout = () => {
			const { width, height } = window.getContentBounds();
			view.setBounds({
				x: 0,
				y: toolbarHeight,
				width,
				height: Math.max(1, height - toolbarHeight),
			});
		};
		layout();
		window.on("resize", layout);
		window.webContents.setWindowOpenHandler(() => ({ action: "deny" }));
		window.webContents.on("will-navigate", (event) => event.preventDefault());
		contents.setWindowOpenHandler(() => ({ action: "deny" }));
		contents.on("will-frame-navigate", (event) => {
			if (
				!webUrl(event.url) &&
				(event.isMainFrame || event.url !== "about:blank")
			)
				event.preventDefault();
		});
		contents.on("will-redirect", (event) => {
			if (!webUrl(event.url)) event.preventDefault();
		});
		contents.on("did-start-navigation", (event) => {
			if (!event.isMainFrame) return;
			browser.version++;
			browser.status = 0;
			this.last = undefined;
		});
		contents.on("did-navigate", (_, url, code) => {
			browser.status = code;
			browser.address = url;
			if (!window.isDestroyed())
				window.webContents.send(
					`${viewChannel}:state`,
					this.toolbarState(browser),
				);
		});
		contents.on("did-navigate-in-page", (_, url, main) => {
			if (!main) return;
			browser.address = url;
			if (!window.isDestroyed())
				window.webContents.send(
					`${viewChannel}:state`,
					this.toolbarState(browser),
				);
		});
		window.on("closed", () => {
			if (!contents.isDestroyed())
				contents.close({ waitForBeforeUnload: false });
			if (this.surface === browser) this.surface = undefined;
			this.last = undefined;
		});
		void window
			.loadURL(this.toolbar)
			.then(() => {
				if (!window.isDestroyed()) window.show();
			})
			.catch(() => {
				if (!window.isDestroyed()) window.destroy();
			});
		return browser;
	}

	private async navigate(address: string, signal: AbortSignal) {
		signal.throwIfAborted();
		const browser = this.open();
		const deadline = AbortSignal.any([signal, AbortSignal.timeout(18000)]);
		browser.status = 0;
		this.last = undefined;
		try {
			const loading = browser.contents.loadURL(address);
			const next = browser.version;
			await bounded(loading, deadline, () => {
				if (!browser.contents.isDestroyed() && browser.version <= next + 1)
					browser.contents.stop();
			});
			this.checkPage(browser);
		} catch (error) {
			signal.throwIfAborted();
			if (deadline.aborted)
				throw new Error("Страница загружалась больше 18 секунд.");
			if (browser.status >= 400) throw error;
			throw new Error(
				"Браузер не смог открыть страницу. Проверьте адрес и соединение.",
			);
		}
	}

	private async back(signal: AbortSignal) {
		const browser = this.current();
		if (!browser.contents.navigationHistory.canGoBack())
			throw new Error("В истории браузера нет предыдущей страницы.");
		const finished = () => done?.();
		let done: (() => void) | undefined;
		const loading = new Promise<void>((resolve) => {
			done = resolve;
		});
		browser.contents.once("did-stop-loading", finished);
		const finishedInPage = (_: unknown, __: string, mainFrame: boolean) => {
			if (mainFrame) finished();
		};
		browser.contents.on("did-navigate-in-page", finishedInPage);
		browser.contents.navigationHistory.goBack();
		try {
			await bounded(
				loading,
				AbortSignal.any([signal, AbortSignal.timeout(16000)]),
				() => {
					if (!browser.contents.isDestroyed()) browser.contents.stop();
				},
			);
			this.checkPage(browser);
		} finally {
			browser.contents.removeListener("did-stop-loading", finished);
			browser.contents.removeListener("did-navigate-in-page", finishedInPage);
		}
	}

	private checkPage(browser: BrowserSurface) {
		if (browser.status >= 400)
			throw new Error(`Сайт вернул HTTP ${browser.status}.`);
		if (browser.contents.isDestroyed() || !webUrl(browser.contents.getURL()))
			throw new Error("Страница браузера недоступна.");
	}

	private async observe(signal: AbortSignal): Promise<Snapshot> {
		const browser = this.current();
		this.checkPage(browser);
		const version = browser.version;
		const result = await bounded(
			browser.contents.executeJavaScriptInIsolatedWorld(991, [
				{ code: pageSnapshot },
			]) as Promise<Snapshot>,
			AbortSignal.any([signal, AbortSignal.timeout(6000)]),
		);
		if (
			!result ||
			version !== browser.version ||
			result.url !== browser.contents.getURL()
		)
			throw new Error(
				"Страница изменилась во время чтения. Повторите команду.",
			);
		const links = result.links.flatMap((link) => {
			const url = linkAddress(link.url);
			return url ? [{ label: singleLine(link.label), url }] : [];
		});
		const snapshot = {
			title: singleLine(result.title) || new URL(result.url).hostname,
			url: result.url,
			text: result.text,
			links,
		};
		this.last = { ...snapshot, version };
		return snapshot;
	}

	private links(snapshot: Snapshot): ToolResult {
		const links = snapshot.links.slice(0, 24);
		const entries = links.map(
			(link, index) => `${index + 1}. ${link.label} · ${link.url}`,
		);
		return {
			text: entries.length
				? [snapshot.title, ...entries].join("\n")
				: "На текущей странице нет доступных ссылок.",
			links: links.map(({ label }) => label),
		};
	}
}
