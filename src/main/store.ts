import { randomUUID } from "node:crypto";
import { DatabaseSync } from "node:sqlite";
import type { Memory, Message, Settings } from "../shared/types.js";
import { defaults, updateSettings } from "./settings.js";

type OrderedMessage = Message & { seq: number };
const contextText = "CASE WHEN local=0 THEN text ELSE context END";
const stopWords = new Set(
	"вспомни напомни найди переписке истории говорили рассказывал говорил какой какая какое какие было была были этот этот этой меня мне что про как наш мы это пожалуйста the and what our did about remember".split(
		" ",
	),
);
function topics(query: string) {
	return [
		...new Set(
			(query.toLowerCase().match(/[\p{L}\p{N}]+/gu) ?? [])
				.filter((word) => word.length >= 3 && !stopWords.has(word))
				.map((word) =>
					word.length >= 6
						? word.replace(
								/(?:ами|ями|ого|ему|ам|ом|ах|ов|ый|ой|ая|ую|а|е|у|ы|и)$/u,
								"",
							)
						: word,
				),
		),
	].slice(0, 10);
}

export function openStore(filename: string) {
	const db = new DatabaseSync(filename);
	db.exec(`PRAGMA journal_mode = WAL;
		PRAGMA busy_timeout = 1500;
    PRAGMA secure_delete = ON;
    CREATE TABLE IF NOT EXISTS state (key TEXT PRIMARY KEY, value TEXT NOT NULL);
    CREATE TABLE IF NOT EXISTS messages (id TEXT PRIMARY KEY, role TEXT NOT NULL, text TEXT NOT NULL, at INTEGER NOT NULL);
    CREATE TABLE IF NOT EXISTS memory (id TEXT PRIMARY KEY, text TEXT NOT NULL);
    CREATE TABLE IF NOT EXISTS reminders (id TEXT PRIMARY KEY, text TEXT NOT NULL, due INTEGER NOT NULL);
		CREATE INDEX IF NOT EXISTS reminders_due ON reminders(due);`);
	const read = <T>(key: string, fallback: T): T => {
		const row = db.prepare("SELECT value FROM state WHERE key = ?").get(key);
		if (!row) return fallback;
		try {
			return JSON.parse(String(row.value)) as T;
		} catch {
			return fallback;
		}
	};
	const write = (key: string, value: unknown) => {
		db.prepare(
			"INSERT INTO state VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value",
		).run(key, JSON.stringify(value));
	};
	const settings = () => {
		const saved = read<Partial<Settings> | null>("settings", {}) || {};
		const candidate = { ...saved };
		for (const field of ["name", "wakeAlias", "voiceId"] as const) {
			try {
				updateSettings(defaults, { [field]: candidate[field] });
			} catch {
				delete candidate[field];
			}
		}
		return {
			...updateSettings(defaults, candidate),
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
	if (
		!db
			.prepare("PRAGMA table_info(messages)")
			.all()
			.some((column) => column.name === "context")
	)
		db.exec("ALTER TABLE messages ADD COLUMN context TEXT");
	const history = (limit = 80, forModel = false) =>
		(
			db
				.prepare(
					`SELECT id,role,${forModel ? "COALESCE(context,text) AS text" : "text"},at FROM messages ${forModel ? "WHERE local=0 OR context IS NOT NULL " : ""}ORDER BY rowid DESC LIMIT ?`,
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
	// Index only content that may be included in a model request, including old profiles.
	if (
		!db.prepare("SELECT 1 FROM sqlite_master WHERE name='chat_search'").get()
	) {
		db.exec("BEGIN");
		try {
			db.exec(`CREATE VIRTUAL TABLE chat_search USING fts5(body, content='');
				INSERT INTO chat_search(rowid,body) SELECT rowid,${contextText} FROM messages WHERE ${contextText} IS NOT NULL;
				CREATE TRIGGER search_new_message AFTER INSERT ON messages
				WHEN new.local=0 OR new.context IS NOT NULL BEGIN
					INSERT INTO chat_search(rowid,body) VALUES(new.rowid,CASE WHEN new.local=0 THEN new.text ELSE new.context END);
				END; COMMIT`);
		} catch (error) {
			db.exec("ROLLBACK");
			throw error;
		}
	}
	const search = (query: string, before: number) => {
		const terms = topics(query);
		if (!terms.length) return [];
		return db
			.prepare(`WITH hits AS (
			SELECT rowid AS seq FROM chat_search WHERE chat_search MATCH ? AND rowid < ? ORDER BY rank LIMIT 8
		), nearby AS (
			SELECT seq FROM hits UNION SELECT hits.seq + CASE WHEN m.role='user' THEN 1 ELSE -1 END FROM hits JOIN messages m ON m.rowid=hits.seq
		)
		SELECT rowid AS seq,id,role,${contextText} AS text,at FROM messages
		WHERE rowid IN (SELECT seq FROM nearby) AND rowid < ? AND ${contextText} IS NOT NULL ORDER BY rowid`)
			.all(
				terms.map((term) => `"${term}"*`).join(" OR "),
				before,
				before,
			) as unknown as OrderedMessage[];
	};
	function fit(rows: Message[], budget: number): Message[] {
		const selected: Message[] = [];
		for (let i = rows.length - 1; i >= 0 && budget > 0; i--) {
			const row = rows[i],
				text = row.text.slice(0, Math.min(2400, budget));
			if (text) selected.push({ ...row, text });
			budget -= text.length + 24;
		}
		return selected.reverse();
	}
	function conversation(query: string) {
		const latest = (
			db
				.prepare(`SELECT rowid AS seq,id,role,${contextText} AS text,at FROM messages
			WHERE ${contextText} IS NOT NULL ORDER BY rowid DESC LIMIT 96`)
				.all() as unknown as OrderedMessage[]
		).reverse();
		const recent = fit(latest, 16000);
		const first = latest.find((row) => row.id === recent[0]?.id);
		return [...fit(first ? search(query, first.seq) : [], 4800), ...recent];
	}
	function facts(query: string) {
		const terms = topics(query);
		const rows = db
			.prepare("SELECT text FROM memory ORDER BY rowid DESC")
			.all() as { text: string }[];
		const ranked = rows
			.map(({ text }) => ({
				text,
				score: terms.filter((term) => text.toLowerCase().includes(term)).length,
			}))
			.sort((a, b) => b.score - a.score);
		let budget = 4800;
		const selected: string[] = [];
		for (const { text } of ranked) {
			if (text.length > budget) continue;
			selected.push(text);
			budget -= text.length;
			if (!budget || selected.length === 64) break;
		}
		return selected;
	}
	return {
		read,
		write,
		savePreferences(next: Settings, protectedApis?: unknown) {
			if (protectedApis === undefined) {
				write("settings", next);
				return;
			}
			db.exec("BEGIN");
			try {
				write("settings", next);
				write("protectedApis", protectedApis);
				db.exec("COMMIT");
			} catch (error) {
				db.exec("ROLLBACK");
				throw error;
			}
		},
		settings,
		history,
		older: (before: string) =>
			(
				db
					.prepare(`SELECT id,role,text,at FROM messages
			WHERE rowid < (SELECT rowid FROM messages WHERE id=?) ORDER BY rowid DESC LIMIT 50`)
					.all(before) as unknown as Message[]
			).reverse(),
		lastUserContext: () =>
			(
				db
					.prepare(
						"SELECT CASE WHEN local=0 THEN text ELSE context END AS text FROM messages WHERE role='user' ORDER BY rowid DESC LIMIT 1",
					)
					.get()?.text as string | null
			)?.slice(0, 2400),
		conversation,
		facts,
		searchHistory: (query: string) =>
			fit(search(query, Number.MAX_SAFE_INTEGER), 4800),
		remember,
		addExchange(
			user: Message,
			answer: Message,
			local = false,
			context?: string,
		) {
			const insert = db.prepare(
				"INSERT INTO messages(id,role,text,at,local,context) VALUES (?, ?, ?, ?, ?, ?)",
			);
			db.exec("BEGIN");
			try {
				insert.run(
					user.id,
					user.role,
					user.text,
					user.at,
					Number(local),
					context ? "Запросил действие на компьютере." : null,
				);
				insert.run(
					answer.id,
					answer.role,
					answer.text,
					answer.at,
					Number(local),
					context || null,
				);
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
		reminders: (now: number) =>
			db
				.prepare("SELECT * FROM reminders WHERE due <= ? ORDER BY due LIMIT 32")
				.all(now) as unknown as {
				id: string;
				text: string;
				due: number;
			}[],
		dismiss: (id: string) =>
			db.prepare("DELETE FROM reminders WHERE id = ?").run(id),
		clear(all: boolean) {
			db.exec("BEGIN");
			try {
				db.exec("INSERT INTO chat_search(chat_search) VALUES('delete-all')");
				db.exec(
					all
						? "DELETE FROM messages; DELETE FROM memory; DELETE FROM reminders; DELETE FROM state;"
						: "DELETE FROM messages;",
				);
				db.exec("COMMIT");
			} catch (error) {
				db.exec("ROLLBACK");
				throw error;
			}
			db.exec("PRAGMA wal_checkpoint(TRUNCATE)");
		},
		close: () => db.close(),
	};
}

export type Store = ReturnType<typeof openStore>;
