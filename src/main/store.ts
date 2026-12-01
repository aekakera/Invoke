import { randomUUID } from "node:crypto";
import { DatabaseSync } from "node:sqlite";
import type { Memory, Message, Settings } from "../shared/types.js";
import { defaults, updateSettings } from "./settings.js";

export function openStore(filename: string) {
	const db = new DatabaseSync(filename);
	db.exec(`PRAGMA journal_mode = WAL;
    PRAGMA secure_delete = ON;
    CREATE TABLE IF NOT EXISTS state (key TEXT PRIMARY KEY, value TEXT NOT NULL);
    CREATE TABLE IF NOT EXISTS messages (id TEXT PRIMARY KEY, role TEXT NOT NULL, text TEXT NOT NULL, at INTEGER NOT NULL);
    CREATE TABLE IF NOT EXISTS memory (id TEXT PRIMARY KEY, text TEXT NOT NULL);
    CREATE TABLE IF NOT EXISTS reminders (id TEXT PRIMARY KEY, text TEXT NOT NULL, due INTEGER NOT NULL);`);
	const read = <T>(key: string, fallback: T): T => {
		const row = db.prepare("SELECT value FROM state WHERE key = ?").get(key);
		return row ? (JSON.parse(String(row.value)) as T) : fallback;
	};
	const write = (key: string, value: unknown) => {
		db.prepare(
			"INSERT INTO state VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value",
		).run(key, JSON.stringify(value));
	};
	const settings = () => {
		const saved = read<Partial<Settings>>("settings", {});
		return {
			...updateSettings(defaults, saved),
			roots: Array.isArray(saved.roots) ? saved.roots : [],
		};
	};
	if (
		!db
			.prepare("PRAGMA table_info(messages)")
			.all()
			.some((column) => column.name === "local")
	)
		db.exec("ALTER TABLE messages ADD COLUMN local INTEGER NOT NULL DEFAULT 0");
	const history = (limit = 80, forModel = false) =>
		(
			db
				.prepare(
					`SELECT id,role,text,at FROM messages ${forModel ? "WHERE local=0 " : ""}ORDER BY rowid DESC LIMIT ?`,
				)
				.all(limit) as unknown as Message[]
		).reverse();
	const remember = (text: string) => {
		if (!text.trim() || text.length > 2000)
			throw new Error("Запись должна содержать от 1 до 2000 символов.");
		const item = { id: randomUUID(), text: text.trim() };
		db.prepare("INSERT INTO memory VALUES (?, ?)").run(item.id, item.text);
		return item;
	};
	return {
		read,
		write,
		settings,
		history,
		remember,
		addExchange(user: Message, answer: Message, local = false) {
			const insert = db.prepare(
				"INSERT INTO messages(id,role,text,at,local) VALUES (?, ?, ?, ?, ?)",
			);
			db.exec("BEGIN");
			try {
				for (const item of [user, answer])
					insert.run(item.id, item.role, item.text, item.at, Number(local));
				db.exec("COMMIT");
			} catch (error) {
				db.exec("ROLLBACK");
				throw error;
			}
		},
		memories: () =>
			db
				.prepare("SELECT id, text FROM memory ORDER BY rowid DESC")
				.all() as unknown as Memory[],
		forget: (id: string) =>
			db.prepare("DELETE FROM memory WHERE id = ?").run(id),
		remind(text: string, due: number) {
			db.prepare("INSERT INTO reminders VALUES (?, ?, ?)").run(
				randomUUID(),
				text,
				due,
			);
		},
		reminders: () =>
			db.prepare("SELECT * FROM reminders ORDER BY due").all() as unknown as {
				id: string;
				text: string;
				due: number;
			}[],
		dismiss: (id: string) =>
			db.prepare("DELETE FROM reminders WHERE id = ?").run(id),
		clear(all: boolean) {
			db.exec(
				all
					? "DELETE FROM messages; DELETE FROM memory; DELETE FROM reminders; DELETE FROM state;"
					: "DELETE FROM messages;",
			);
			db.exec(
				"PRAGMA wal_checkpoint(TRUNCATE); VACUUM; PRAGMA wal_checkpoint(TRUNCATE);",
			);
		},
		close: () => db.close(),
	};
}

export type Store = ReturnType<typeof openStore>;
