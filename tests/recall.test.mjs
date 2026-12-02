import test from "node:test";
import assert from "node:assert/strict";
import { DatabaseSync } from "node:sqlite";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { openStore } from "../dist/main/store.js";

test("migrates existing conversations and retrieves old exchanges within a bounded prompt", () => {
	const dir = mkdtempSync(join(tmpdir(), "jarvis-recall-")),
		file = join(dir, "memory.db");
	const old = new DatabaseSync(file);
	old.exec(
		"CREATE TABLE messages(id TEXT PRIMARY KEY, role TEXT, text TEXT, at INTEGER); INSERT INTO messages VALUES ('u','user','Проект Северянка',1),('a','assistant','Срок в марте',2)",
	);
	old.close();
	const db = openStore(file);
	try {
		for (let i = 0; i < 60; i++)
			db.addExchange(
				{ id: "u" + i, role: "user", text: "Новое сообщение " + i, at: i },
				{ id: "a" + i, role: "assistant", text: "Ответ " + i, at: i },
			);
		db.addExchange(
			{ id: "p", role: "user", text: "Северянка private", at: 100 },
			{ id: "q", role: "assistant", text: "private", at: 101 },
			true,
			"Буфер прочитан.",
		);
		const context = db.conversation("Вспомни проект Северянка");
		assert.equal(context[0].id, "u");
		assert.equal(context[1].id, "a");
		assert.ok(context.length > 24);
		assert.ok(context.every((m) => !m.text.includes("private")));
		assert.equal(new Set(context.map((m) => m.id)).size, context.length);
		db.remember("Любимый цвет Северянки — серый");
		for (let i = 0; i < 80; i++) db.remember("Обычный факт " + i);
		assert.match(db.facts("Северянка")[0], /серый/);
		db.clear(false);
		assert.deepEqual(db.conversation("Северянка"), []);
	} finally {
		db.close();
		rmSync(dir, { recursive: true, force: true });
	}
});
