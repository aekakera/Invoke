import { appendFile, rename, stat } from "node:fs/promises";
import { join } from "node:path";

type JobType = "ask" | "asr" | "tts";
type LogFields = Record<string, string | number | boolean>;

export class Journal {
	readonly path: string;
	private queue: Promise<void> = Promise.resolve();
	private pending = 0;
	private bytes?: number;
	constructor(folder: string) {
		this.path = join(folder, "jarvis.log");
	}
	write(event: string, fields: LogFields = {}) {
		if (this.pending >= 64) return;
		const row = `${JSON.stringify({ at: new Date().toISOString(), event, ...fields })}\n`;
		this.pending++;
		this.queue = this.queue
			.then(async () => {
				this.bytes ??= await stat(this.path).then(
					(file) => file.size,
					() => 0,
				);
				if (this.bytes + Buffer.byteLength(row) > 256_000) {
					await rename(this.path, `${this.path}.1`);
					this.bytes = 0;
				}
				await appendFile(this.path, row, "utf8");
				this.bytes += Buffer.byteLength(row);
			})
			.catch(() => {
				this.bytes = undefined;
			})
			.finally(() => {
				this.pending--;
			});
	}
	flush() {
		return this.queue;
	}
}

export class Jobs {
	private active = new Map<
		string,
		{ controller: AbortController; id: string }
	>();
	private head?: { controller: AbortController; done: Promise<void> };
	constructor(private readonly journal: Journal) {}

	cancel(id?: string) {
		for (const item of this.active.values())
			if (id === undefined || item.id === id) item.controller.abort();
	}

	async drain() {
		await this.head?.done;
	}

	async run<T>(
		type: JobType,
		id: string,
		task: (signal: AbortSignal) => Promise<T>,
	): Promise<T> {
		if (typeof id !== "string" || !/^[\w-]{1,96}$/u.test(id))
			throw new Error("Запрос недействителен.");
		if (this.active.size >= 12)
			throw new Error("Слишком много задач одновременно.");
		const key = `${type}.${id}`;
		const controller = new AbortController();
		this.active.get(key)?.controller.abort();
		this.active.set(key, { controller, id });
		const prior = type === "ask" ? this.head : undefined;
		prior?.controller.abort();
		const result = (async () => {
			await prior?.done;
			controller.signal.throwIfAborted();
			const started = performance.now();
			let outcome = "ok";
			try {
				return await task(controller.signal);
			} catch (error) {
				outcome = controller.signal.aborted
					? "cancelled"
					: error instanceof Error && error.name === "TimeoutError"
						? "timeout"
						: "failed";
				throw error;
			} finally {
				this.journal.write(type, {
					outcome,
					ms: Math.round(performance.now() - started),
				});
			}
		})();
		const done = result.then(
			() => {},
			() => {},
		);
		if (type === "ask") this.head = { controller, done };
		try {
			return await result;
		} finally {
			if (this.active.get(key)?.controller === controller)
				this.active.delete(key);
			if (this.head?.controller === controller) this.head = undefined;
		}
	}
}
