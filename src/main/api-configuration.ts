import { safeStorage } from "electron";
import { endpoint, recognitionAvailable, type Config } from "./providers.js";

export interface ProtectedApis {
	llm?: { base: string; sealed: string };
	fish?: string;
}

function seal(key: string) {
	if (!safeStorage.isEncryptionAvailable())
		throw new Error("Хранилище ключей недоступно. Подключите ключ через файл.");
	return safeStorage.encryptString(key).toString("base64");
}

function open(sealed?: string) {
	if (!sealed) return;
	try {
		return safeStorage.decryptString(Buffer.from(sealed, "base64"));
	} catch {
		return undefined;
	}
}

function cleanKey(field: unknown) {
	if (typeof field !== "string") return "";
	const key = field.trim();
	if (key.length > 4096 || /[^\x21-\x7e]/u.test(key))
		throw new Error("В ключе API есть недопустимые символы.");
	return key;
}

function canonical(base: string | undefined) {
	return endpoint(base)?.href.replace(/\/$/u, "") ?? "";
}

function safeBase(base: string | undefined) {
	try {
		return canonical(base);
	} catch {
		return "";
	}
}

export function withProtectedApis(
	fallback: Config,
	saved: ProtectedApis,
): Config {
	const fish = open(saved.fish) || fallback.fish;
	if (!saved.llm) return { ...fallback, fish };
	const { base, sealed } = saved.llm;
	return {
		...fallback,
		fish,
		base,
		key: open(sealed),
		model: base === safeBase(fallback.base) ? fallback.model : undefined,
		freeRouter: false,
	};
}

export function apiSummary(effective: Config, saved: ProtectedApis) {
	return {
		manual: Boolean(saved.llm),
		router: Boolean(effective.freeRouter),
		base: safeBase(effective.base),
		model: effective.model ?? "",
		key: Boolean(effective.key),
		fish: Boolean(effective.fish),
		gigaAsr: recognitionAvailable(effective, "cloudru"),
		savedFish: Boolean(saved.fish),
	};
}

export function updateProtectedApis(
	previous: ProtectedApis,
	patch: unknown,
	fallback: Config,
): ProtectedApis {
	if (!patch || typeof patch !== "object")
		throw new Error("Настройки API недоступны.");
	const input = patch as Record<string, unknown>;
	const next = { ...previous };
	if (input.mode === "auto") delete next.llm;
	else if (input.mode === "manual") {
		const base = canonical(
			typeof input.base === "string" ? input.base.trim() : "",
		);
		if (!base || base.length > 1024)
			throw new Error("Укажите HTTPS-адрес API.");
		const submitted = cleanKey(input.key);
		const existing = previous.llm;
		if (submitted) next.llm = { base, sealed: seal(submitted) };
		else if (existing?.base === base && open(existing.sealed))
			next.llm = existing;
		else if (fallback.key && base === safeBase(fallback.base))
			next.llm = { base, sealed: seal(fallback.key) };
		else throw new Error("Введите ключ для выбранного адреса API.");
	} else throw new Error("Выберите способ подключения модели.");
	const fish = cleanKey(input.fish);
	if (fish) next.fish = seal(fish);
	else if (input.useFileFish === true) delete next.fish;
	return next;
}
