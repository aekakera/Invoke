import test from "node:test";
import assert from "node:assert/strict";
import {
	clampRect,
	displaysInOrder,
	frameBetween,
	nearPointer,
	parseMove,
	place,
} from "../dist/main/window-layout.js";
const primary = { x: 0, y: 0, width: 1280, height: 740 };
const left = { x: -1024, y: 110, width: 1024, height: 650 };
const widget = { x: 810, y: 101, width: 382, height: 550 };

test("voice placement examples and monitor ordinals", () => {
	for (const [command, argument, target] of [
		["Передвинься вправо", "right"],
		["Уйди в нижний угол", "bottom_right"],
		["Переместись на второй монитор", "stay", "2"],
		["Центрируй окно на третьем экране", "center", "3"],
		["Не мешай мне работать", "clear"],
		["Вернись обратно", "back"],
		["Расположись там, где ты не будешь мешать", "clear"],
		["Переместись в левый верхний угол", "top_left"],
	])
		assert.deepEqual(
			parseMove(command),
			{ argument, ...(argument !== "back" ? { target } : {}) },
			command,
		);
	assert.equal(parseMove("Как переместиться на второй монитор?"), undefined);
	assert.equal(parseMove("Перемести документ вправо"), undefined);
	assert.equal(parseMove("Передвинь окно браузера влево"), undefined);
});
test("monitor coordinates are work-area DIPs and order is stable", () => {
	const monitors = displaysInOrder(
		[
			{ id: 6, workArea: left },
			{ id: 3, workArea: primary },
		],
		3,
	);
	assert.deepEqual(
		monitors.map((m) => m.id),
		[3, 6],
	);
	const moved = place(widget, left, "bottom_right", { x: 10, y: 15 }, primary);
	assert.deepEqual(moved, { x: -398, y: 194, width: 382, height: 550 });
	assert.deepEqual(
		clampRect(widget, { x: -350, y: 60, width: 280, height: 300 }),
		{ x: -350, y: 60, width: 280, height: 300 },
	);
});
test("clearance avoids pointer and easing starts and ends with smaller steps", () => {
	const point = { x: 1004, y: 240 },
		moved = place(widget, primary, "clear", point);
	assert.equal(nearPointer(moved, point), false);
	const x = (t) => frameBetween(widget, moved, t).x;
	assert.ok(Math.abs(x(0.05) - x(0)) < Math.abs(x(0.55) - x(0.5)));
	assert.ok(Math.abs(x(1) - x(0.95)) < Math.abs(x(0.55) - x(0.5)));
	assert.deepEqual(frameBetween(widget, moved, 1), moved);
});
