import { productName } from "./brand.js";

export const DEFAULT_NAME = productName;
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

// ASR can switch alphabets within a single Russian utterance.
const letters: Record<string, string> = {
	а: "a",
	б: "b",
	в: "v",
	г: "g",
	д: "d",
	е: "e",
	ж: "zh",
	з: "z",
	и: "i",
	й: "y",
	к: "k",
	л: "l",
	м: "m",
	н: "n",
	о: "o",
	п: "p",
	р: "r",
	с: "s",
	т: "t",
	у: "u",
	ф: "f",
	х: "kh",
	ц: "ts",
	ч: "ch",
	ш: "sh",
	щ: "shch",
	ъ: "",
	ы: "y",
	ь: "",
	э: "e",
	ю: "yu",
	я: "ya",
};
function pronunciation(word: string) {
	return (
		fold(word).replace(/[а-я]/gu, (letter) => letters[letter]) || fold(word)
	);
}

export function wakeNames(name: string, alias: string): string[] {
	const names = [name, alias].filter(Boolean);
	if (["invoke", "инвок", "инвоук"].includes(fold(name)))
		names.push(productName, "Инвок", "Инвоук");
	if (names.some((value) => ["maksa", "maxa"].includes(pronunciation(value))))
		names.push("Макса", "Maxa", "Макс", "Max");
	const defaultVariants = ["jarvis", "джарвис"];
	if (defaultVariants.includes(fold(name)))
		names.push(fold(name) === "jarvis" ? "Джарвис" : "Jarvis");
	if (["assistant", "ассистент"].includes(fold(name)))
		names.push(fold(name) === "assistant" ? "Ассистент" : "Assistant");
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
		.map((name) => words(name).map((match) => pronunciation(match[0])))
		.filter((name) => name.length)
		.sort((left, right) => right.length - left.length);
	const offsets = greetings.has(fold(tokens[0][0])) ? [0, 1] : [0];
	for (const offset of offsets) {
		for (const name of variants) {
			if (
				!name.every(
					(word, index) =>
						Boolean(tokens[offset + index]) &&
						pronunciation(tokens[offset + index][0]) === word,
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
