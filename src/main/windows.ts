import { app } from "electron";
import { execFile } from "node:child_process";
import { readFileSync } from "node:fs";
import { join } from "node:path";

import type { ToolAction } from "./harness.js";
type WindowAction =
	| Extract<ToolAction, `window_${string}` | `ui_${string}`>
	| "launch_installed"
	| "window_handle"
	| "youtube_recommendation"
	| "volume";

export async function desktopAction(
	action: WindowAction,
	argument: string,
	target: string,
	signal: AbortSignal,
) {
	if (process.platform !== "win32")
		throw new Error("Управление окнами доступно в Windows.");
	if (
		action !== "window_list" &&
		action !== "launch_installed" &&
		action !== "youtube_recommendation" &&
		action !== "volume" &&
		!target.trim()
	)
		throw new Error("Укажи название приложения.");
	const source = readFileSync(
		join(app.getAppPath(), "src/main/windows.ps1"),
		"utf8",
	);
	const input = Buffer.from(
		JSON.stringify({ action, argument, target, assistantPid: process.pid }),
		"utf8",
	).toString("base64");
	const powershell = join(
		process.env.SystemRoot || "C:\\Windows",
		"System32",
		"WindowsPowerShell",
		"v1.0",
		"powershell.exe",
	);
	const output = await new Promise<string>((resolve, reject) => {
		const child = execFile(
			powershell,
			[
				"-NoProfile",
				"-NonInteractive",
				"-STA",
				"-Command",
				"[Console]::InputEncoding=[Text.UTF8Encoding]::new($false); & ([ScriptBlock]::Create([Console]::In.ReadToEnd()))",
			],
			{
				windowsHide: true,
				signal,
				timeout: 15000,
				env: { ...process.env, JARVIS_WINDOW_INPUT: input },
			},
			(error, stdout) => {
				if (error)
					reject(
						signal.reason ??
							new Error(
								error.killed
									? "Windows не успела выполнить действие."
									: "Не удалось запустить управление Windows.",
							),
					);
				else resolve(stdout);
			},
		);
		// Only the packaged driver goes through stdin. Command arguments are JSON data.
		child.stdin?.on("error", reject);
		child.stdin?.end(source, "utf8");
	});
	const result = JSON.parse(output.trim()) as { text?: string; error?: string };
	if (!result.text)
		throw new Error(result.error || "Windows не выполнила действие.");
	return result.text;
}
