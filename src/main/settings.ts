import { DEFAULT_NAME, cleanName } from "../shared/identity.js";
import type { Settings } from "../shared/types.js";

export const defaults: Settings = {
	name: DEFAULT_NAME,
	wakeAlias: "",
	wakeEnabled: true,
	muted: false,
	speak: true,
	dnd: false,
	alwaysOnTop: true,
	autostart: false,
	notifications: true,
	memoryEnabled: true,
	historyEnabled: true,
	autoMove: true,
	microphone: "",
	asrProvider: "fish",
	output: "",
	voiceId: "",
	speed: 0.96,
	sensitivity: 1,
	size: "regular",
	model: "",
	modelMode: "auto",
	roots: [],
};

const switches = [
	"wakeEnabled",
	"muted",
	"speak",
	"dnd",
	"alwaysOnTop",
	"autostart",
	"notifications",
	"memoryEnabled",
	"historyEnabled",
	"autoMove",
] as const;
const strings = ["microphone", "output", "voiceId", "model"] as const;

export function updateSettings(previous: Settings, patch: unknown): Settings {
	if (!patch || typeof patch !== "object") return previous;
	const input = patch as Record<string, unknown>;
	const next = { ...previous };
	if ("name" in input) {
		next.name = cleanName(input.name);
		if (next.name !== previous.name) next.wakeAlias = "";
	}
	if ("wakeAlias" in input)
		next.wakeAlias = input.wakeAlias === "" ? "" : cleanName(input.wakeAlias);
	for (const field of switches)
		if (typeof input[field] === "boolean") next[field] = input[field];
	for (const field of strings)
		if (typeof input[field] === "string")
			next[field] = input[field].trim().slice(0, 256);
	if (
		input.modelMode === "auto" ||
		input.modelMode === "local" ||
		input.modelMode === "cloud"
	)
		next.modelMode = input.modelMode;
	if (input.asrProvider === "fish" || input.asrProvider === "cloudru")
		next.asrProvider = input.asrProvider;
	if (next.voiceId && !/^[a-f0-9]{32}$/i.test(next.voiceId))
		throw new Error("Укажите 32-символьный Voice ID из Fish Audio.");
	if (typeof input.speed === "number" && Number.isFinite(input.speed))
		next.speed = Math.min(1.5, Math.max(0.7, input.speed));
	if (
		typeof input.sensitivity === "number" &&
		Number.isFinite(input.sensitivity)
	)
		next.sensitivity = Math.min(2.5, Math.max(0.5, input.sensitivity));
	if (
		input.size === "compact" ||
		input.size === "regular" ||
		input.size === "large"
	)
		next.size = input.size;
	return next;
}
