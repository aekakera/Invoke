import test from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { cleanName, matchAddress, wakeNames } from "../dist/shared/identity.js";
import { defaults, updateSettings } from "../dist/main/settings.js";
import { openStore } from "../dist/main/store.js";

for (const [phrase, name, alias, expected] of [
	["Hey, Jarvis, What time is it?", "JARVIS", "", "What time is it?"],
	["Джарвис!", "JARVIS", "", ""],
	["Инвок, который час?", "Invoke", "", "который час?"],
	["Эй, НОВА! Который час?", "NOVA", "Нова", "Который час?"],
	["Нова… Открой блокнот", "Nova", "", "Открой блокнот"],
	["Nova, привет", "Нова", "", "привет"],
	["Нова", "Nova", "", ""],
	["Maxa, привет!", "Maksa", "Maksa", "привет!"],
	["Макса", "Maksa", "", ""],
	["Максим, открой окно", "Maksa", "", null],
	["найди видео про Макса", "Maksa", "", null],
	["Хей, СЕМА, привет", "Сёма", "", "привет"],
	["hello, blue bird — Open Notes.", "Blue Bird", "", "Open Notes."],
	["новатор", "Нова", "", null],
	["Расскажи о Нова", "Нова", "", null],
	["Hey Jarvis, stop", "Нова", "", null],
	["Hey, Mary Ann, read it", "Mary", "Mary Ann", "read it"],
]) {
	test(phrase, () =>
		assert.deepEqual(
			matchAddress(phrase, wakeNames(name, alias)),
			expected === null ? null : { command: expected },
		),
	);
}
test("invalid names and normalized spaces", () => {
	assert.equal(cleanName("  Blue   Bird "), "Blue Bird");
	for (const name of ["", "   ", "---", "1234", "<a>", "я".repeat(33)])
		assert.throws(() => cleanName(name));
});
test("renamed identity survives restart and private tool results stay local", () => {
	const dir = mkdtempSync(join(tmpdir(), "ascii-tests-")),
		file = join(dir, "db");
	let db = openStore(file);
	try {
		db.write(
			"settings",
			updateSettings(defaults, { name: "Нова", wakeEnabled: true }),
		);
		const user = { id: "1", role: "user", text: "read clipboard", at: 10 },
			answer = { id: "2", role: "assistant", text: "private", at: 11 };
		db.addExchange(user, answer, true);
		db.close();
		db = openStore(file);
		assert.equal(db.settings().name, "Нова");
		assert.equal(db.settings().wakeEnabled, true);
		assert.deepEqual(
			db.history().map((row) => ({ ...row })),
			[user, answer],
		);
		assert.deepEqual(db.history(16, true), []);
		db.addExchange(
			{ ...user, id: "3" },
			{ ...answer, id: "4" },
			true,
			"Буфер обмена прочитан.",
		);
		assert.deepEqual(
			db.history(16, true).map((m) => m.text),
			["Запросил действие на компьютере.", "Буфер обмена прочитан."],
		);
	} finally {
		db.close();
		rmSync(dir, { recursive: true });
	}
});
