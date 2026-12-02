import { placements } from "./window-layout.js";

export const actions = [
	"open_app",
	"open_site",
	"web_search",
	"play_video",
	"play_recommendation",
	"search_video",
	"find_file",
	"read_document",
	"create_text_file",
	"open_file",
	"list_folder",
	"open_folder",
	"browser_open",
	"browser_search",
	"browser_read",
	"browser_links",
	"browser_buttons",
	"browser_fields",
	"browser_click",
	"browser_type",
	"browser_scroll",
	"browser_follow",
	"browser_back",
	"browser_vision",
	"note",
	"clipboard_read",
	"clipboard_write",
	"volume",
	"clock",
	"timer",
	"system_info",
	"screenshot",
	"analyze_screen",
	"analyze_window",
	"window_list",
	"window_focus",
	"window_state",
	"ui_inspect",
	"ui_click",
	"ui_type",
	"ui_key",
	"move_self",
] as const;
export type ToolAction = (typeof actions)[number];
export type StepStatus = "verified" | "dispatched" | "fallback";
export interface Evidence {
	kind: "file" | "web" | "screen";
	title: string;
	url?: string;
}
export interface ToolResult {
	text: string;
	status?: StepStatus;
	notice?: string;
	analyze?: boolean;
	image?: string;
	source?: Evidence;
	links?: string[];
	artifact?: string;
}
export interface ToolCall {
	action: ToolAction;
	argument: string;
	seconds?: number;
	target?: string;
}

export const maxSteps = 8;
export interface StepProgress {
	action: ToolAction;
	index: number;
	total: number;
	phase: "running" | "settled" | "failed";
	status?: StepStatus;
}

export class PlanError extends Error {
	constructor(
		message: string,
		readonly completed = 0,
		readonly invalid = false,
	) {
		super(message);
	}
}

export async function runSteps(
	steps: ToolCall[],
	signal: AbortSignal,
	run: (step: ToolCall) => Promise<ToolResult>,
	progress?: (step: StepProgress) => void,
	allowed: readonly ToolAction[] = actions,
): Promise<ToolResult> {
	if (!steps.length || steps.length > maxSteps)
		throw new PlanError(
			"За один запрос можно выполнить до восьми действий.",
			0,
			true,
		);
	for (const [index, step] of steps.entries()) {
		if (
			!step ||
			!actions.includes(step.action) ||
			typeof step.argument !== "string" ||
			step.argument.length > 4000 ||
			(step.target !== undefined &&
				(typeof step.target !== "string" || step.target.length > 200))
		)
			throw new PlanError("Некорректное действие в плане.", 0, true);
		if (!allowed.includes(step.action))
			throw new PlanError("Это действие не следует из запроса.", 0, true);
		if (
			(step.action.startsWith("ui_") ||
				step.action === "browser_type" ||
				step.action === "window_focus" ||
				step.action === "window_state") &&
			!step.target?.trim()
		)
			throw new PlanError("Для действия нужно указать окно.", 0, true);
		if (
			step.action === "window_state" &&
			!["minimize", "maximize", "restore"].includes(step.argument)
		)
			throw new PlanError("Укажите, как изменить состояние окна.", 0, true);
		if (
			step.action === "volume" &&
			!/^(?:up|down|mute|unmute|toggle|status|set:(?:[0-9]|[1-9][0-9]|100))$/u.test(
				step.argument,
			)
		)
			throw new PlanError(
				"Громкость должна быть от 0 до 100 процентов.",
				0,
				true,
			);
		if (
			step.action === "timer" &&
			(!Number.isSafeInteger(step.seconds) ||
				(step.seconds ?? 0) < 1 ||
				(step.seconds ?? 0) > 31_536_000)
		)
			throw new PlanError("Укажите длительность от секунды до года.", 0, true);
		if (
			step.action === "move_self" &&
			(!placements.some((placement) => placement === step.argument) ||
				(step.target !== undefined && !/^[1-9]\d?$/u.test(step.target)))
		)
			throw new PlanError(
				"Укажите угол, сторону, центр или номер монитора.",
				0,
				true,
			);
		if (
			[
				"open_site",
				"open_app",
				"web_search",
				"ui_click",
				"ui_type",
				"ui_key",
				"find_file",
				"read_document",
				"open_file",
				"list_folder",
				"open_folder",
				"analyze_window",
				"browser_open",
				"browser_search",
				"browser_follow",
				"browser_click",
				"browser_type",
				"note",
				"clipboard_write",
			].includes(step.action) &&
			!step.argument.trim()
		)
			throw new PlanError("В команде не указан объект действия.", 0, true);
		if (
			[
				"read_document",
				"analyze_screen",
				"analyze_window",
				"browser_read",
				"browser_vision",
			].includes(step.action) &&
			index !== steps.length - 1
		)
			throw new PlanError(
				"Поместите анализ документа или экрана в конец команды.",
				0,
				true,
			);
	}
	const completed: string[] = [];
	for (const [index, step] of steps.entries()) {
		signal.throwIfAborted();
		const info = { action: step.action, index: index + 1, total: steps.length };
		progress?.({ ...info, phase: "running" });
		try {
			const output = await run(step);
			signal.throwIfAborted();
			if (!output.text.trim() && !output.analyze)
				throw new Error("Действие не подтвердило результат.");
			progress?.({
				...info,
				phase: "settled",
				status: output.status ?? "verified",
			});
			if (output.analyze) return { ...output, notice: completed.join("\n") };
			if (steps.length === 1) return output;
			completed.push(output.text);
		} catch (error) {
			signal.throwIfAborted();
			progress?.({ ...info, phase: "failed" });
			if (steps.length === 1) throw error;
			const reason = error instanceof Error ? error.message : String(error);
			throw new PlanError(
				`Выполнено шагов: ${completed.length} из ${steps.length}. Шаг ${completed.length + 1}: ${reason}`,
				completed.length,
			);
		}
	}
	return { text: completed.join("\n") };
}

export function notepadPlan(text: string): ToolCall[] | undefined {
	const match = text
		.trim()
		.match(
			/^(?:открой|запусти)\s+блокнот\s*[,]?\s*(?:и(?:\s+затем)?|затем|потом)\s+(?:напечатай|напиши|вставь)(?:\s+(?:туда|там|в н[её]м))?\s+([\s\S]+)$/iu,
		);
	if (match)
		return [
			{ action: "open_app", argument: "notepad" },
			{ action: "ui_type", target: "notepad", argument: match[1] },
		];
}
