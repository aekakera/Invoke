import { setTimeout as tick } from "node:timers/promises";
import { type BrowserWindow, screen } from "electron";
import type { Settings } from "../shared/types.js";
import {
	clampRect,
	displaysInOrder,
	frameBetween,
	nearPointer,
	place,
	sameRect,
	type Placement,
	type Rect,
} from "./window-layout.js";

const sizes = {
	compact: { width: 320, height: 416 },
	regular: { width: 350, height: 455 },
	large: { width: 420, height: 546 },
};

export function widgetBounds(
	size: Settings["size"],
	saved: number[] = [],
): Rect {
	const primary = screen.getPrimaryDisplay();
	const dimensions = sizes[size];
	if (
		!Array.isArray(saved) ||
		!Number.isFinite(saved[0]) ||
		!Number.isFinite(saved[1])
	)
		return place(
			{ ...dimensions, x: primary.workArea.x, y: primary.workArea.y },
			primary.workArea,
			"top_right",
			screen.getCursorScreenPoint(),
		);
	const rect = { ...dimensions, x: saved[0], y: saved[1] };
	return clampRect(rect, screen.getDisplayMatching(rect).workArea);
}

export class WidgetWindow {
	private operation?: AbortController;
	private last?: Rect;
	private persistTimer?: NodeJS.Timeout;
	private manualAt = -Infinity;
	private pinnedByDrag = false;
	reduceMotion = false;

	constructor(
		private readonly window: BrowserWindow,
		private readonly save: (rect: Rect) => void,
		private readonly settings: () => Settings,
	) {
		window.on("will-move", () => {
			this.manualAt = performance.now();
			this.pinnedByDrag = true;
			this.stop("Пользователь переместил окно.");
		});
		window.on("move", () => this.scheduleSave());
		window.on("hide", () => this.stop("Окно свернуто."));
		screen.on("display-removed", this.reflow);
		screen.on("display-metrics-changed", this.reflow);
	}

	private stop(message: string) {
		this.operation?.abort(new Error(message));
	}

	private scheduleSave() {
		clearTimeout(this.persistTimer);
		this.persistTimer = setTimeout(() => {
			if (!this.operation && !this.window.isDestroyed())
				this.save(this.window.getBounds());
		}, 260);
	}

	reflow = () => {
		this.stop("Рабочая область изменилась. Команду можно повторить.");
		if (this.window.isDestroyed()) return;
		const actual = this.window.getBounds();
		const wanted = widgetBounds(this.settings().size, [actual.x, actual.y]);
		if (!sameRect(actual, wanted)) this.window.setBounds(wanted);
	};

	apply(autoMove: boolean) {
		if (!autoMove) this.stop("Автоматическое перемещение отключено.");
		const actual = this.window.getBounds();
		const safe = widgetBounds(this.settings().size, [actual.x, actual.y]);
		if (!sameRect(actual, safe)) {
			this.stop("Размер окна изменился.");
			this.window.setBounds(safe);
		}
	}

	avoidPointer() {
		if (
			this.pinnedByDrag ||
			!this.settings().autoMove ||
			this.operation ||
			!nearPointer(this.window.getBounds(), screen.getCursorScreenPoint())
		)
			return;
		void this.move(
			"clear",
			undefined,
			new AbortController().signal,
			true,
		).catch(() => {});
	}

	async move(
		position: Placement,
		monitor: string | undefined,
		parent: AbortSignal,
		automatic = false,
	): Promise<string> {
		parent.throwIfAborted();
		if (automatic && !this.settings().autoMove)
			throw new Error("Автоматическое перемещение отключено.");
		if (performance.now() - this.manualAt < 400)
			throw new Error("Сейчас окно перемещается вручную.");
		const origin = this.window.getBounds();
		const area = screen.getDisplayMatching(origin);
		const displays = displaysInOrder(
			screen.getAllDisplays(),
			screen.getPrimaryDisplay().id,
		);
		const destination = monitor ? displays[Number(monitor) - 1] : area;
		if (!destination) throw new Error(`Монитор ${monitor} не подключён.`);
		if (position === "back" && !this.last)
			throw new Error("Предыдущее положение пока не сохранено.");
		const next =
			position === "back" && this.last
				? widgetBounds(this.settings().size, [this.last.x, this.last.y])
				: place(
						{ ...origin, ...sizes[this.settings().size] },
						destination.workArea,
						position === "back" ? "stay" : position,
						screen.getCursorScreenPoint(),
						area.workArea,
					);
		if (sameRect(origin, next) && !this.operation)
			return "Окно уже в нужном месте.";
		this.stop("Началось другое перемещение.");
		const operation = new AbortController();
		this.operation = operation;
		const signal = AbortSignal.any([operation.signal, parent]);
		const duration =
			this.reduceMotion || !this.window.isVisible()
				? 0
				: Math.min(
						680,
						Math.max(
							240,
							Math.hypot(next.x - origin.x, next.y - origin.y) * 0.45,
						),
					);
		try {
			const started = performance.now();
			let frame = origin;
			while (duration) {
				await tick(16, undefined, { signal });
				const progress = (performance.now() - started) / duration;
				if (progress >= 1) break;
				const step = frameBetween(origin, next, progress);
				if (!sameRect(step, frame)) this.window.setBounds(step);
				frame = step;
			}
			signal.throwIfAborted();
			this.window.setBounds(next);
			await tick(32, undefined, { signal });
			const actual = this.window.getBounds();
			const display = screen.getDisplayMatching(next).workArea;
			const difference = Math.max(
				Math.abs(actual.x - next.x),
				Math.abs(actual.y - next.y),
				Math.abs(actual.width - next.width),
				Math.abs(actual.height - next.height),
			);
			if (
				difference > 3 ||
				actual.x < display.x ||
				actual.y < display.y ||
				actual.x + actual.width > display.x + display.width ||
				actual.y + actual.height > display.y + display.height
			)
				throw new Error("Windows не подтвердила положение окна.");
			this.last = origin;
			if (!automatic) this.pinnedByDrag = false;
			return monitor && position !== "back"
				? `Переместился на монитор ${monitor}.`
				: "Переместил окно.";
		} catch (error) {
			throw signal.aborted ? signal.reason : error;
		} finally {
			if (this.operation === operation) {
				this.operation = undefined;
				if (
					signal.aborted &&
					performance.now() - this.manualAt > 400 &&
					!this.window.isDestroyed()
				) {
					const current = this.window.getBounds();
					const safe = widgetBounds(this.settings().size, [
						current.x,
						current.y,
					]);
					if (!sameRect(current, safe)) this.window.setBounds(safe);
				}
				this.scheduleSave();
			}
		}
	}
	dispose() {
		clearTimeout(this.persistTimer);
		this.stop("Приложение завершает работу.");
		if (!this.window.isDestroyed()) this.save(this.window.getBounds());
		screen.off("display-removed", this.reflow);
		screen.off("display-metrics-changed", this.reflow);
	}
}
