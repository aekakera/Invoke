export const DEFAULT_NAME = "JARVIS";
export const MAX_NAME_LENGTH = 32;

export function cleanName(value: unknown): string {
	if (typeof value !== "string") throw new Error("Введите имя ассистента.");
	const name = value.normalize("NFKC").trim().replace(/\s+/gu, " ");
	if (
		[...name].length > MAX_NAME_LENGTH ||
		!/^[\p{L}\p{N}][\p{L}\p{M}\p{N} '-]*$/u.test(name) ||
		!/\p{L}/u.test(name)
	) {
		throw new Error(
			"Имя должно содержать буквы. Можно добавить цифры, пробел, дефис или апостроф. Длина — до 32 символов.",
		);
	}
	return name;
}

function words(text: string) {
	return [...text.matchAll(/[\p{L}\p{M}\p{N}]+/gu)];
}

function fold(word: string) {
	return word.toLowerCase().replaceAll("ё", "е");
}

export function wakeNames(name: string, alias: string): string[] {
	const names = [name, alias].filter(Boolean);
	const defaultVariants = ["jarvis", "джарвис"];
	if (defaultVariants.includes(fold(name)))
		names.push(fold(name) === "jarvis" ? "Джарвис" : "Jarvis");
	return [...new Map(names.map((value) => [fold(value), value])).values()];
}

const greetings = new Set([
	"hey",
	"hi",
	"hello",
	"ok",
	"okay",
	"эй",
	"хей",
	"привет",
	"окей",
	"ок",
]);

export function matchAddress(
	transcript: string,
	names: string[],
): { command: string } | null {
	const text = transcript.normalize("NFKC");
	const tokens = words(text);
	if (!tokens.length) return null;
	const variants = names
		.map((name) => words(name).map((match) => fold(match[0])))
		.filter((name) => name.length)
		.sort((left, right) => right.length - left.length);
	const offsets = greetings.has(fold(tokens[0][0])) ? [0, 1] : [0];
	for (const offset of offsets) {
		for (const name of variants) {
			if (
				!name.every(
					(word, index) => fold(tokens[offset + index]?.[0] ?? "") === word,
				)
			)
				continue;
			const last = tokens[offset + name.length - 1];
			return {
				command: text
					.slice(last.index + last[0].length)
					.replace(/^[\s\p{P}]+/u, "")
					.trim(),
			};
		}
	}
	return null;
}
