import { opendir, readFile, realpath, stat } from "node:fs/promises";
import { createRequire } from "node:module";
import {
	basename,
	dirname,
	extname,
	isAbsolute,
	join,
	relative,
	sep,
} from "node:path";
import type { ToolResult } from "./harness.js";

const textLimit = 20000;
const textExtensions = ["txt", "md", "csv", "tsv", "json", "log"];
const imageExtensions = ["png", "jpg", "jpeg", "webp", "bmp"];
export const documentExtensions = [
	...textExtensions,
	"pdf",
	"docx",
	...imageExtensions,
];

function comparable(value: string) {
	return process.platform === "win32" ? value.toLowerCase() : value;
}

function fileName(value: string) {
	return comparable(basename(value));
}

export async function resolveDocument(
	reference: string,
	roots: string[],
	signal: AbortSignal,
) {
	const name = reference.trim().replace(/^[«"']|[»"']$/gu, "");
	if (!name || name.startsWith("\\\\") || name.startsWith("//"))
		throw new Error("Укажите имя или путь к локальному файлу.");
	if (isAbsolute(name)) {
		const found = await realpath(name).catch(() => undefined);
		if (found && !found.startsWith("\\\\")) return found;
		throw new Error("Файл по этому пути не найден.");
	}
	const folders = [
		...new Set(
			await Promise.all(roots.map((root) => realpath(root).catch(() => root))),
		),
	];
	const direct = new Set<string>();
	for (const root of folders) {
		signal.throwIfAborted();
		const candidate = await realpath(join(root, name)).catch(() => null);
		if (!candidate) continue;
		const position = relative(root, candidate);
		if (
			position &&
			!isAbsolute(position) &&
			position !== ".." &&
			!position.startsWith(`..${sep}`) &&
			(await stat(candidate).catch(() => null))?.isFile()
		)
			direct.add(candidate);
	}
	if (direct.size === 1) return [...direct][0];
	if (direct.size > 1)
		throw new Error(
			"Найдено несколько файлов с этим именем. Укажите полный путь или приложите файл.",
		);
	if (name.includes("/") || name.includes("\\"))
		throw new Error("Файл по этому пути не найден.");
	const target = fileName(name);
	const queue = folders.map((path) => ({ path, depth: 0 }));
	const matches = new Set<string>();
	let visited = 0;
	for (let index = 0; index < queue.length && visited < 6500; index++) {
		const { path, depth } = queue[index];
		try {
			for await (const entry of await opendir(path)) {
				signal.throwIfAborted();
				if (++visited > 6500) break;
				if (entry.isSymbolicLink() || entry.name.startsWith(".")) continue;
				const child = join(path, entry.name);
				if (entry.isDirectory() && depth < 5)
					queue.push({ path: child, depth: depth + 1 });
				if (entry.isFile() && fileName(entry.name) === target)
					matches.add(child);
			}
		} catch {
			signal.throwIfAborted();
		}
		if (matches.size > 1) break;
	}
	if (matches.size !== 1 || visited > 6500) {
		if (matches.size > 1)
			throw new Error(
				"Найдено несколько файлов с этим именем. Укажите полный путь или приложите файл.",
			);
		throw new Error(
			"Не нашёл файл на рабочем столе, в документах или загрузках. Укажите полный путь или приложите файл.",
		);
	}
	return [...matches][0];
}

function decodeText(data: Uint8Array) {
	if (data[0] === 255 && data[1] === 254)
		return new TextDecoder("utf-16le").decode(data);
	if (data[0] === 254 && data[1] === 255)
		return new TextDecoder("utf-16be").decode(data);
	try {
		return new TextDecoder("utf-8", { fatal: true }).decode(data);
	} catch {
		return new TextDecoder("windows-1251").decode(data);
	}
}

function limited(text: string) {
	return text.length > textLimit
		? `${text.slice(0, textLimit)}\n[Показан начальный фрагмент файла.]`
		: text;
}

export async function readDocument(
	path: string,
	protectedFiles: string[],
	signal: AbortSignal,
): Promise<ToolResult> {
	signal.throwIfAborted();
	const actual = await realpath(path);
	const filename = basename(actual);
	const protectedNames = await Promise.all(
		protectedFiles.map((file) => realpath(file).catch(() => file)),
	);
	if (
		actual.startsWith("\\\\") ||
		/^(?:\.env(?:\.|$)|api\.txt$)/i.test(filename) ||
		protectedNames.some((file) => comparable(file) === comparable(actual))
	)
		throw new Error(
			"Этот файл содержит настройки подключения или находится вне локального диска.",
		);
	const extension = extname(filename).slice(1).toLowerCase();
	const info = await stat(actual);
	if (!info.isFile() || !documentExtensions.includes(extension))
		throw new Error(
			"Поддерживаются PDF, DOCX, текст, таблицы CSV и изображения PNG, JPG, WEBP, BMP.",
		);
	if (info.size > 32 * 1024 * 1024)
		throw new Error("Файл больше 32 МБ. Приложите нужный фрагмент отдельно.");
	const data = await readFile(actual, { signal });
	const common = {
		source: { kind: "file" as const, title: filename },
		analyze: true,
	};
	if (imageExtensions.includes(extension)) {
		const { loadImage, createCanvas } = await import("@napi-rs/canvas");
		const image = await loadImage(data);
		signal.throwIfAborted();
		const scale = Math.min(1, 1500 / Math.max(image.width, image.height));
		const canvas = createCanvas(
			Math.max(1, Math.round(image.width * scale)),
			Math.max(1, Math.round(image.height * scale)),
		);
		const pen = canvas.getContext("2d");
		pen.fillStyle = "#fff";
		pen.fillRect(0, 0, canvas.width, canvas.height);
		pen.drawImage(image, 0, 0, canvas.width, canvas.height);
		return {
			...common,
			text: `Изображение ${filename}`,
			image: canvas.toDataURL("image/jpeg", 0.88),
		};
	}
	if (extension === "pdf")
		return { ...common, ...(await readPdf(data, signal)) };
	const text =
		extension === "docx"
			? (await (await import("mammoth")).extractRawText({ buffer: data })).value
			: decodeText(data);
	signal.throwIfAborted();
	if (!text.trim() || text.includes("\0"))
		throw new Error("В файле нет читаемого текста.");
	return { ...common, text: limited(text) };
}

async function readPdf(data: Uint8Array, signal: AbortSignal) {
	const { getDocument } = await import("pdfjs-dist/legacy/build/pdf.mjs");
	const require = createRequire(import.meta.url);
	const root = dirname(require.resolve("pdfjs-dist/package.json"));
	const asset = (directory: string) =>
		`${join(root, directory).replaceAll("\\", "/")}/`;
	const loading = getDocument({
		data: Uint8Array.from(data),
		cMapUrl: asset("cmaps"),
		cMapPacked: true,
		standardFontDataUrl: asset("standard_fonts"),
		wasmUrl: asset("wasm"),
		useWorkerFetch: false,
		useSystemFonts: true,
	});
	const stop = () => {
		void loading.destroy().catch(() => {});
	};
	signal.addEventListener("abort", stop, { once: true });
	try {
		signal.throwIfAborted();
		const pdf = await loading.promise;
		const parts: string[] = [];
		let chars = 0;
		let pages = 0;
		for (
			let number = 1;
			number <= Math.min(pdf.numPages, 40) && chars < textLimit;
			number++
		) {
			signal.throwIfAborted();
			const page = await pdf.getPage(number);
			const content = await page.getTextContent();
			const text = content.items
				.map((item) =>
					"str" in item ? item.str + (item.hasEOL ? "\n" : " ") : "",
				)
				.join("")
				.trim();
			page.cleanup();
			pages = number;
			if (!text) continue;
			const part = `Страница ${number}\n${text}`;
			parts.push(part);
			chars += part.length;
		}
		if (parts.length) {
			const summary = [
				`Просмотрено страниц ${pages} из ${pdf.numPages}.`,
				...parts,
			].join("\n\n");
			return { text: limited(summary) };
		}
		const { createCanvas } = await import("@napi-rs/canvas");
		const page = await pdf.getPage(1);
		const natural = page.getViewport({ scale: 1 });
		const viewport = page.getViewport({
			scale: 1500 / Math.max(natural.width, natural.height),
		});
		const canvas = createCanvas(
			Math.ceil(viewport.width),
			Math.ceil(viewport.height),
		);
		await page.render({
			canvas: canvas as unknown as HTMLCanvasElement,
			viewport,
		}).promise;
		signal.throwIfAborted();
		return {
			text: `Скан PDF. Изображение страницы 1 из ${pdf.numPages}.`,
			image: canvas.toDataURL("image/jpeg", 0.88),
		};
	} catch (error) {
		signal.throwIfAborted();
		if (error instanceof Error && error.name === "PasswordException")
			throw new Error("PDF защищён паролем. Приложите открываемую копию.");
		throw error;
	} finally {
		signal.removeEventListener("abort", stop);
		await loading.destroy().catch(() => {});
	}
}
