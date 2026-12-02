export interface Point {
	x: number;
	y: number;
}
export interface Rect extends Point {
	width: number;
	height: number;
}
export interface WorkDisplay {
	id: number;
	workArea: Rect;
}

export const placements = [
	"left",
	"right",
	"top",
	"bottom",
	"top_left",
	"top_right",
	"bottom_left",
	"bottom_right",
	"center",
	"clear",
	"stay",
	"back",
] as const;
export type Placement = (typeof placements)[number];

export function parseMove(
	text: string,
): { argument: Placement; target?: string } | undefined {
	if (
		!/^(?:передвинь(?:ся)?|перемести(?:сь)?|сдвинь(?:ся)?|уйди|отодвинь(?:ся)?|расположи(?:сь)?|верни(?:сь)?|центрируй|не мешай|освободи (?:мне )?(?:экран|рабочую)|move|center|go back)(?:\s|$)/iu.test(
			text,
		)
	)
		return;
	const value = text.toLowerCase();
	const object = value.match(
		/^(?:передвинь|перемести|сдвинь|отодвинь|расположи|верни|центрируй)\s+(.+)/u,
	)?.[1];
	if (
		object &&
		!/^(?:(?:(?:сво[её]|тво[её])\s+)?окно(?:\s+(?:в(?:\s|право|лево|низ|верх)|на\s|к\s|обратно|как было)|$)|в\s|вправо|влево|вверх|вниз|на\s|обратно)/u.test(
			object,
		)
	)
		return;
	if (
		/^move\s/u.test(value) &&
		!/^move\s+(?:(?:yourself|your window|the widget)\s+)?(?:to\s+|left|right|up|down|back|center)/u.test(
			value,
		)
	)
		return;
	const monitor = value.match(
		/(?:монитор(?:е)?\s*(?:№\s*)?(\d+)|\bmonitor\s*(\d+)|(?:на|к)\s+(перв\p{L}*|втор\p{L}*|трет\p{L}*|четв[её]рт\p{L}*|\d+)(?:-й)?\s+(?:монитор|экран))/u,
	);
	const ordinals = ["перв", "втор", "трет", "четв"];
	const ordinal = monitor?.[3];
	const number = Number(monitor?.[1] ?? monitor?.[2] ?? ordinal);
	const index = Number.isFinite(number)
		? number
		: ordinal
			? ordinals.findIndex((part) => ordinal.startsWith(part)) + 1
			: undefined;
	const target = index === undefined ? undefined : String(index);
	if (
		/обратно|прежн(?:ее|юю)|как было|\bback\b/u.test(value) ||
		/^вернись$/u.test(value)
	)
		return { argument: "back" };
	if (/центр|\bcenter\b/u.test(value)) return { argument: "center", target };
	if (
		/^(?:не мешай|освободи)|не будешь мешать|не меша(?:ть|л)|в сторону|с глаз/u.test(
			value,
		)
	)
		return { argument: "clear", target };
	const left = /влево|лев[а-я]*|(?<!\w)left(?!\w)/u.test(value);
	const right = /вправо|прав[а-я]*|(?<!\w)right(?!\w)/u.test(value);
	const upper = /вверх|верхн[а-я]*|\btop\b/u.test(value);
	const lower = /вниз|нижн[а-я]*|\bbottom\b/u.test(value);
	if ((left && right) || (upper && lower)) return;
	if (left)
		return {
			argument: upper ? "top_left" : lower ? "bottom_left" : "left",
			target,
		};
	if (right)
		return {
			argument: upper ? "top_right" : lower ? "bottom_right" : "right",
			target,
		};
	if (upper)
		return { argument: /угол/u.test(value) ? "top_right" : "top", target };
	if (lower)
		return {
			argument: /угол/u.test(value) ? "bottom_right" : "bottom",
			target,
		};
	if (target) return { argument: "stay", target };
	if (/угол|отодвинь/u.test(value)) return { argument: "clear" };
}

export function displaysInOrder<T extends WorkDisplay>(
	displays: T[],
	primaryId: number,
) {
	return displays
		.slice()
		.sort(
			(a, b) =>
				Number(b.id === primaryId) - Number(a.id === primaryId) ||
				a.workArea.x - b.workArea.x ||
				a.workArea.y - b.workArea.y ||
				a.id - b.id,
		);
}

const padding = (size: number, span: number) =>
	Math.min(16, Math.floor(Math.max(0, span - size) / 2));
const bound = (value: number, min: number, max: number) =>
	Math.round(Math.max(min, Math.min(value, max)));
export function clampRect(rect: Rect, area: Rect): Rect {
	const width = Math.min(rect.width, area.width),
		height = Math.min(rect.height, area.height);
	const padX = padding(width, area.width),
		padY = padding(height, area.height);
	return {
		x: bound(rect.x, area.x + padX, area.x + area.width - width - padX),
		y: bound(rect.y, area.y + padY, area.y + area.height - height - padY),
		width,
		height,
	};
}

export const corners = [
	"top_left",
	"top_right",
	"bottom_left",
	"bottom_right",
] as const;
export const sameRect = (a: Rect, b: Rect) =>
	a.x === b.x && a.y === b.y && a.width === b.width && a.height === b.height;

function overlap(a: Rect, b: Rect) {
	return (
		Math.max(0, Math.min(a.x + a.width, b.x + b.width) - Math.max(a.x, b.x)) *
		Math.max(0, Math.min(a.y + a.height, b.y + b.height) - Math.max(a.y, b.y))
	);
}
const distance = (a: Point, b: Point) => Math.hypot(a.x - b.x, a.y - b.y);

export function place(
	rect: Rect,
	area: Rect,
	position: Exclude<Placement, "back">,
	pointer: Point,
	fromArea: Rect = area,
): Rect {
	if (position === "clear") {
		const activity = {
			x: pointer.x - 140,
			y: pointer.y - 112,
			width: 280,
			height: 224,
		};
		const center = {
			x: area.x + area.width * 0.24,
			y: area.y + area.height * 0.2,
			width: area.width * 0.52,
			height: area.height * 0.6,
		};
		const score = (option: Rect) =>
			4 * overlap(option, activity) +
			overlap(option, center) +
			2 * distance(rect, option);
		return corners
			.map((corner) => place(rect, area, corner, pointer))
			.sort((a, b) => score(a) - score(b))[0];
	}
	const current =
		fromArea === area
			? rect
			: {
					...rect,
					x: area.x + ((rect.x - fromArea.x) * area.width) / fromArea.width,
					y: area.y + ((rect.y - fromArea.y) * area.height) / fromArea.height,
				};
	const point = { x: current.x, y: current.y };
	if (position.includes("left")) point.x = area.x;
	if (position.includes("right")) point.x = area.x + area.width;
	if (position.includes("top")) point.y = area.y;
	if (position.includes("bottom")) point.y = area.y + area.height;
	if (position === "center") {
		point.x = area.x + (area.width - rect.width) / 2;
		point.y = area.y + (area.height - rect.height) / 2;
	}
	return clampRect({ ...rect, ...point }, area);
}

export function nearPointer(rect: Rect, point: Point) {
	return (
		point.x >= rect.x - 24 &&
		point.x < rect.x + rect.width + 24 &&
		point.y >= rect.y - 24 &&
		point.y < rect.y + rect.height + 24
	);
}

export function frameBetween(from: Rect, to: Rect, at: number): Rect {
	const t = Math.max(0, Math.min(1, at));
	const ease = t * t * (3 - 2 * t);
	return {
		x: Math.round(from.x + (to.x - from.x) * ease),
		y: Math.round(from.y + (to.y - from.y) * ease),
		width: Math.round(from.width + (to.width - from.width) * ease),
		height: Math.round(from.height + (to.height - from.height) * ease),
	};
}
