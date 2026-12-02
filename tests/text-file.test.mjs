import assert from "node:assert/strict";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { recognizeIntent } from "../dist/main/intent.js";
import { createTextFile } from "../dist/main/text-file.js";

test("voice TXT requests keep the literal text and create a new UTF-8 file", async (t) => {
	const folder = await mkdtemp(join(tmpdir(), "invoke-text-"));
	t.after(() => rm(folder, { recursive: true, force: true }));
	const signal = new AbortController().signal;
	const {
		steps: [step],
	} = recognizeIntent("Создай тхт файл с надписью максимка");
	assert.deepEqual(step, { action: "create_text_file", argument: "максимка" });
	const first = await createTextFile(
		step.argument,
		step.target,
		folder,
		signal,
	);
	const second = await createTextFile(
		"Другой текст",
		undefined,
		folder,
		signal,
	);
	assert.match(first, /Заметка\.txt$/u);
	assert.match(second, /Заметка \(2\)\.txt$/u);
	assert.equal(await readFile(first, "utf8"), "максимка");
	await assert.rejects(
		createTextFile("Замена", "Заметка.txt", folder, signal),
		/уже существует/u,
	);
	assert.equal(await readFile(first, "utf8"), "максимка");
	assert.deepEqual(
		recognizeIntent(
			"Создай файл «смета.txt» с текстом «Строка, и открой файл.\nЕщё строка!»",
		).steps,
		[
			{
				action: "create_text_file",
				target: "смета.txt",
				argument: "Строка, и открой файл.\nЕщё строка!",
			},
		],
	);
});
