export const STATES = [
	"IDLE",
	"LISTENING",
	"THINKING",
	"SPEAKING",
	"PROCESSING",
	"SUCCESS",
	"ERROR",
	"SLEEP",
] as const;
export type State = (typeof STATES)[number];

export interface Settings {
	name: string;
	wakeAlias: string;
	wakeEnabled: boolean;
	muted: boolean;
	speak: boolean;
	dnd: boolean;
	alwaysOnTop: boolean;
	autostart: boolean;
	notifications: boolean;
	memoryEnabled: boolean;
	historyEnabled: boolean;
	autoMove: boolean;
	microphone: string;
	asrProvider: "fish" | "cloudru";
	output: string;
	voiceId: string;
	speed: number;
	sensitivity: number;
	size: "compact" | "regular" | "large";
	model: string;
	modelMode: "auto" | "local" | "cloud";
	roots: string[];
}

export interface Message {
	id: string;
	role: "user" | "assistant";
	text: string;
	at: number;
}
export interface Memory {
	id: string;
	text: string;
}
