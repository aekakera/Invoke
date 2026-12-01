import { capture, play } from "./audio.js";
import { animate } from "./orb.js";
import { matchAddress, wakeNames } from "../dist/shared/identity.js";

const api = window.desktop,
	$ = (id) => document.getElementById(id);
const initial = await api.initial();
let hasVoice = initial.fish;
let wakeRetryDelay = 1000;
let wakeRetryTimer;
const readyAudio = api.readyAudio().catch(() => null);
let settings = initial.settings,
	history = initial.history,
	memories = initial.memories,
	state = "IDLE",
	meter = null;
let current = null,
	panel = "home",
	wakeFailed = false,
	spaceHeld = false;
function renderName() {
	$("title").textContent = settings.name;
	document.title = settings.name;
	$("mute").textContent = settings.muted
		? "Включить микрофон"
		: "Отключить микрофон";
}
function setState(value, detail) {
	state = value;
	$("state").textContent = value;
	$("status").textContent = detail;
	$("talk").textContent =
		current?.mode === "manual" && state === "LISTENING"
			? "Завершить"
			: current && current.mode !== "wake"
				? "Прервать"
				: "Говорить";
	$("activity").textContent =
		meter && state !== "SPEAKING"
			? "активен ●"
			: settings.muted
				? "заблокирован"
				: "выключен";
}
function cancel() {
	clearTimeout(wakeRetryTimer);
	if (current) {
		current.ctl.abort();
		void api.cancel(current.id);
		if (current.speechId) void api.cancel(current.speechId);
		current = null;
	}
	meter = null;
}
function canWake() {
	return (
		panel === "home" &&
		settings.wakeEnabled &&
		!settings.muted &&
		!settings.dnd &&
		!wakeFailed
	);
}
function idle(detail) {
	setState(settings.dnd ? "SLEEP" : "IDLE", detail || "Готов к работе");
	if (canWake() && !current) void run("wake", "", detail);
}
function errorText(error) {
	return String(error.message || error).replace(
		/^.*?Error invoking remote method '[^']+': (Error: )?/,
		"",
	);
}
function message(role, text) {
	const article = document.createElement("article"),
		label = document.createElement("small");
	label.textContent = role === "user" ? "Вы" : settings.name;
	article.append(label, document.createTextNode(text));
	return article;
}
function showHistory() {
	const el = $("history");
	el.replaceChildren(...history.map((m) => message(m.role, m.text)));
	if (!history.length) el.textContent = "Диалог пока пуст.";
}
function setMeter(node) {
	meter = node;
	$("activity").textContent =
		node && state !== "SPEAKING"
			? "активен ●"
			: settings.muted
				? "заблокирован"
				: "выключен";
}
async function run(mode, typed = "", detail) {
	cancel();
	const task = {
		id: crypto.randomUUID(),
		ctl: new AbortController(),
		mode,
		release: {},
	};
	current = task;
	const signal = task.ctl.signal;
	const setTaskMeter = (node) => {
		if (current === task) setMeter(node);
	};
	let nextMode = "",
		summary = "";
	try {
		let text = typed;
		if (mode !== "text") {
			if (settings.muted) throw new Error("Включите микрофон.");
			hasVoice = await api.voiceAvailable();
			if (!hasVoice)
				throw new Error("Для голоса добавьте FISH_API_KEY в настройках API.");
			signal.throwIfAborted();
			setState(
				mode === "wake" ? "IDLE" : "LISTENING",
				detail ||
					(mode === "wake"
						? `Жду обращения «${settings.name}»`
						: mode === "follow"
							? "Слушаю команду…"
							: "Говорите…"),
			);
			const bytes = await capture(
				settings.microphone,
				signal,
				mode,
				setTaskMeter,
				task.release,
			);
			signal.throwIfAborted();
			if (!bytes) return;
			setState("PROCESSING", "Распознаю речь…");
			text = await api.asr(task.id, bytes);
			signal.throwIfAborted();
			wakeRetryDelay = 1000;
		}
		const address = matchAddress(
			text,
			wakeNames(settings.name, settings.wakeAlias),
		);
		if (mode === "wake" && !address) return;
		if (address) {
			text = address.command;
			if (!text) {
				if (mode === "text") {
					const el = message("assistant", "Слушаю.");
					$("history").append(el);
					summary = "Слушаю.";
				} else {
					nextMode = "follow";
					summary = "Слушаю команду…";
					if (settings.speak && !settings.dnd) {
						setState("SPEAKING", "Слушаю.");
						const bytes = await readyAudio;
						if (bytes)
							try {
								await play(
									bytes.slice(0),
									settings.output,
									signal,
									setTaskMeter,
								);
							} catch {
								signal.throwIfAborted();
							}
					}
				}
				return;
			}
		}
		if (!text.trim()) return;
		task.mode = "answer";
		setState("THINKING", "Обдумываю ответ…");
		if (mode === "text") {
			showHistory();
			if (!history.length) $("history").replaceChildren();
			task.bubble = message("assistant", "…");
			$("history").append(message("user", text), task.bubble);
		}
		const result = await api.ask(task.id, text);
		signal.throwIfAborted();
		history.push(result.user, result.answer);
		showHistory();
		summary = result.answer.text;
		if (settings.speak && !settings.dnd && (await api.voiceAvailable())) {
			signal.throwIfAborted();
			setState("PROCESSING", summary);
			let line = result.local ? result.spoken : summary;
			if (task.firstAudio && !result.local && line.startsWith(task.firstLine)) {
				const played = await task.firstAudio;
				signal.throwIfAborted();
				if (played) line = line.slice(task.firstLine.length).trim();
			}
			if (line) {
				const bytes = await api.tts(task.id, line);
				signal.throwIfAborted();
				setState("SPEAKING", summary);
				await play(bytes, settings.output, signal, setTaskMeter);
			}
		}
		setState("SUCCESS", summary);
	} catch (error) {
		if (signal.aborted) return;
		task.ctl.abort();
		if (task.speechId) void api.cancel(task.speechId);
		const problem = errorText(error);
		setState("ERROR", summary ? `${summary} · ${problem}` : problem);
		if (panel === "dialog") {
			if (task.bubble?.isConnected) task.bubble.lastChild.textContent = problem;
			else $("history").append(message("assistant", problem));
		}
		wakeFailed = mode === "wake" && task.mode === "wake" && !nextMode;
		if (
			wakeFailed &&
			/fetch|network|timeout|HTTP (?:429|5\d\d)|сети/iu.test(problem)
		) {
			wakeRetryTimer = setTimeout(() => {
				wakeFailed = false;
				if (!current && canWake()) idle();
			}, wakeRetryDelay);
			wakeRetryDelay = Math.min(30000, wakeRetryDelay * 2);
		}
	} finally {
		if (current === task) {
			current = null;
			setMeter(null);
			if (state === "ERROR") {
				$("talk").textContent = "Говорить";
				if (canWake()) idle($("status").textContent);
			} else if (nextMode) void run(nextMode, "", summary);
			else idle(summary);
		}
	}
}
api.onDelta((id, text) => {
	if (current?.id === id) {
		setState(current.playingFirst ? "SPEAKING" : "THINKING", text);
		if (current.bubble) current.bubble.lastChild.textContent = text;
		const task = current;
		const sentence = text.match(/^([\s\S]{12,}?[.!?])\s+\S/u)?.[1];
		if (
			!task.firstAudio &&
			sentence &&
			settings.speak &&
			!settings.dnd &&
			hasVoice
		) {
			task.firstLine = sentence;
			task.speechId = crypto.randomUUID();
			task.firstAudio = (async () => {
				const bytes = await api.tts(task.speechId, sentence);
				task.ctl.signal.throwIfAborted();
				task.playingFirst = true;
				setState("SPEAKING", text);
				await play(bytes, settings.output, task.ctl.signal, (node) => {
					if (current === task) setMeter(node);
				});
				return true;
			})()
				.catch(() => false)
				.finally(() => {
					task.playingFirst = false;
				});
		}
	}
});
api.onTool((id) => {
	if (current?.id === id) setState("PROCESSING", "Выполняю команду…");
});
api.onReminder((text) => {
	if (!current || current.mode === "wake") setState("SUCCESS", text);
});
function manual() {
	if (current?.mode === "manual" && state === "LISTENING") {
		current.release.requested = true;
		current.release.finish?.();
		return;
	}
	wakeFailed = false;
	void run("manual");
}
$("talk").onclick = manual;
api.onShortcut(() => {
	if (panel !== "home") selectPanel("home");
	manual();
});
window.addEventListener("keydown", (e) => {
	if (e.key === "Escape") {
		cancel();
		wakeFailed = false;
		selectPanel("home");
		return;
	}
	if (
		e.code === "Space" &&
		panel === "home" &&
		!e.repeat &&
		!e.target.closest("button,input,textarea")
	) {
		e.preventDefault();
		spaceHeld = true;
		manual();
	}
});
window.addEventListener("keyup", (e) => {
	if (e.code === "Space" && spaceHeld) {
		spaceHeld = false;
		if (current?.mode === "manual") {
			current.release.requested = true;
			current.release.finish?.();
		}
	}
});
$("mute").onclick = async () => {
	cancel();
	settings = await api.settings({ muted: !settings.muted });
	wakeFailed = false;
	renderName();
	idle();
};
$("hide").onclick = () => api.hide();
async function devices() {
	const items = await navigator.mediaDevices.enumerateDevices().catch(() => []);
	for (const [name, kind] of [
		["microphone", "audioinput"],
		["output", "audiooutput"],
	]) {
		const field = $("prefs").elements[name];
		field.replaceChildren(new Option("Системное устройство", ""));
		for (const device of items.filter((d) => d.kind === kind && d.deviceId))
			field.add(new Option(device.label || kind, device.deviceId));
		if (
			settings[name] &&
			![...field.options].some((o) => o.value === settings[name])
		)
			field.add(new Option("Сохранённое устройство", settings[name]));
		field.value = settings[name];
	}
}
function showMemories() {
	$("memories").replaceChildren(
		...memories.map((item) => {
			const el = document.createElement("article"),
				button = document.createElement("button");
			button.textContent = "Удалить";
			button.onclick = async () => {
				memories = await api.forget(item.id);
				showMemories();
			};
			el.append(button, document.createTextNode(item.text));
			return el;
		}),
	);
	if (!memories.length)
		$("memories").textContent = "Сохранённых записей пока нет.";
}
function selectPanel(value) {
	cancel();
	panel = value;
	for (const id of ["home", "settings", "dialog"]) $(id).hidden = id !== value;
	if (value === "home") {
		idle();
		return;
	}
	if (value === "dialog") {
		showHistory();
		$("message").focus();
		return;
	}
	for (const el of $("prefs").elements)
		if (el.name && el.name in settings) {
			if (el.type === "checkbox") el.checked = settings[el.name];
			else el.value = settings[el.name];
		}
	$("prefError").textContent = "";
	void devices();
	api.initial().then((s) => {
		memories = s.memories;
		showMemories();
	});
}
$("options").onclick = () => selectPanel("settings");
$("chat").onclick = () => selectPanel("dialog");
document.querySelectorAll(".back").forEach((button) => {
	button.onclick = () => selectPanel("home");
});
$("prefs").onsubmit = async (e) => {
	e.preventDefault();
	const patch = {};
	for (const el of e.target.elements)
		if (el.name)
			patch[el.name] =
				el.type === "checkbox"
					? el.checked
					: el.type === "range"
						? el.valueAsNumber
						: el.value.trim();
	try {
		settings = await api.settings(patch);
		wakeFailed = false;
		renderName();
		selectPanel("home");
	} catch (error) {
		$("prefError").textContent = errorText(error);
	}
};
$("config").onclick = () =>
	api.config().catch((e) => {
		$("prefError").textContent = errorText(e);
	});
$("connect").onclick = async () => {
	try {
		const services = await api.connect();
		if (services) {
			hasVoice = await api.voiceAvailable();
			$("prefError").textContent = `Подключено · ${services}`;
		}
	} catch (error) {
		$("prefError").textContent = errorText(error);
	}
};
$("compose").onsubmit = (e) => {
	e.preventDefault();
	const input = $("message"),
		text = input.value.trim();
	if (text) {
		input.value = "";
		void run("text", text);
	}
};
$("message").onkeydown = (e) => {
	if (e.key === "Enter" && !e.shiftKey) {
		e.preventDefault();
		$("compose").requestSubmit();
	}
};
$("clear").onclick = async () => {
	cancel();
	if (await api.clear()) {
		history = [];
		showHistory();
	}
};
$("reset").onclick = async () => {
	cancel();
	if (await api.clear(true)) location.reload();
};
animate(document.querySelector("canvas"), () => ({
	state,
	meter,
	sensitivity: settings.sensitivity,
}));
renderName();
idle();
