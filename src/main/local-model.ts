import { type ChildProcess, spawn } from "node:child_process";
import { randomBytes } from "node:crypto";
import { existsSync, readFileSync } from "node:fs";
import { createServer } from "node:net";
import { dirname, join } from "node:path";
import { setTimeout as wait } from "node:timers/promises";

export const localModelId = "qwen3.5-4b-local";
export interface LocalEndpoint {
	base: string;
	key: string;
	model: string;
}
export interface LocalAccess {
	vision: boolean;
	start(vision?: boolean): Promise<LocalEndpoint>;
}

function loopbackPort() {
	return new Promise<number>((resolve, reject) => {
		const server = createServer().once("error", reject);
		server.listen(0, "127.0.0.1", () => {
			const address = server.address();
			server.close((error) => {
				if (error) reject(error);
				else if (address && typeof address === "object") resolve(address.port);
				else
					reject(new Error("Не удалось выделить порт для локальной модели."));
			});
		});
	});
}

export class LocalModel {
	private readonly executable: string;
	private readonly weights: string;
	private readonly projector: string;
	private readonly children = new Set<ChildProcess>();

	constructor(private readonly directory: string) {
		this.executable = join(directory, "runtime", "llama-server.exe");
		this.weights = join(directory, "Qwen3.5-4B.gguf");
		this.projector = join(directory, "mmproj.gguf");
	}

	get available() {
		return (
			process.platform === "win32" &&
			existsSync(this.executable) &&
			existsSync(this.weights)
		);
	}
	get visionAvailable() {
		return this.available && existsSync(this.projector);
	}

	turn(parent: AbortSignal) {
		let process: ChildProcess | undefined;
		let pending: Promise<LocalEndpoint> | undefined;
		let closed: Promise<void> | undefined;
		let withVision = false;
		const disposal = new AbortController();
		const signal = AbortSignal.any([parent, disposal.signal]);
		const stop = () => {
			process?.kill();
		};
		signal.addEventListener("abort", stop, { once: true });
		const release = async () => {
			stop();
			if (closed)
				await Promise.race([closed, wait(800, undefined, { ref: false })]);
		};
		const launch = async (vision: boolean): Promise<LocalEndpoint> => {
			signal.throwIfAborted();
			if (!this.available)
				throw new Error("Установите локальную Qwen в папку модели.");
			if (vision && !this.visionAvailable)
				throw new Error(
					"Добавьте mmproj.gguf в папку локальной модели для анализа изображений.",
				);
			const port = await loopbackPort();
			signal.throwIfAborted();
			const key = randomBytes(24).toString("hex");
			const base = `http://127.0.0.1:${port}/v1`;
			const device = this.device();
			const child = spawn(
				this.executable,
				[
					"--model",
					this.weights,
					"--alias",
					localModelId,
					"--host",
					"127.0.0.1",
					"--port",
					String(port),
					"--api-key",
					key,
					"--ctx-size",
					"4096",
					"--parallel",
					"1",
					"--threads",
					"4",
					"--gpu-layers",
					"99",
					"--flash-attn",
					"auto",
					"--no-warmup",
					"--jinja",
					"--no-ui",
					"--reasoning",
					"off",
					"--fit",
					"off",
					"--batch-size",
					"384",
					"--ubatch-size",
					"192",
					...(vision
						? ["--mmproj", this.projector, "--image-max-tokens", "768"]
						: []),
					...(device ? ["--device", device] : []),
				],
				{ cwd: dirname(this.executable), windowsHide: true, stdio: "ignore" },
			);
			process = child;
			this.children.add(child);
			const exit = new AbortController();
			closed = new Promise((resolve) => {
				child.once("close", () => {
					this.children.delete(child);
					resolve();
				});
			});
			const fail = () =>
				exit.abort(
					new Error(
						"Локальная модель не запустилась. Проверьте драйвер видеокарты.",
					),
				);
			child.once("error", fail);
			child.once("exit", fail);
			const ready = AbortSignal.any([
				signal,
				exit.signal,
				AbortSignal.timeout(vision ? 30000 : 18000),
			]);
			try {
				while (!ready.aborted) {
					const response = await fetch(`http://127.0.0.1:${port}/health`, {
						headers: { Authorization: `Bearer ${key}` },
						redirect: "error",
						signal: AbortSignal.any([ready, AbortSignal.timeout(500)]),
					}).catch(() => undefined);
					const healthy =
						response?.ok &&
						(await response.json().catch(() => null))?.status === "ok";
					if (healthy && !ready.aborted)
						return { base, key, model: localModelId };
					await wait(65, undefined, { signal: ready });
				}
				throw ready.reason;
			} catch (error) {
				stop();
				throw ready.aborted ? ready.reason : error;
			}
		};
		return {
			vision: this.visionAvailable,
			start: (vision = false) => {
				if (!pending) {
					withVision = vision;
					pending = launch(vision);
				} else if (vision && !withVision) {
					withVision = true;
					pending = pending
						.catch(() => undefined)
						.then(release)
						.then(() => launch(true));
				}
				return pending;
			},
			close: async () => {
				disposal.abort();
				await release();
			},
		};
	}

	stop() {
		for (const child of this.children) child.kill();
	}

	private device() {
		try {
			const value = readFileSync(
				join(this.directory, "device.txt"),
				"utf8",
			).trim();
			return /^Vulkan\d{1,2}$/u.test(value) ? value : undefined;
		} catch {
			return undefined;
		}
	}
}
