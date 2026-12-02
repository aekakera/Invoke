import { animate } from "./orb.js";
import { createSession, errorText } from "./session.js";
import { cloudRuBase, gigaChat4 } from "../dist/shared/cloudru.js";
import { productName } from "../dist/shared/brand.js";

const $ = (id) => document.getElementById(id);
const api = window.desktop;
const providers = {
	groq: { base: "https://api.groq.com/openai/v1", model: "qwen/qwen3.8-27b" },
	cerebras: { base: "https://api.cerebras.ai/v1", model: "qwen-3.8-27b" },
	cloudru: { base: cloudRuBase, model: gigaChat4 },
};
const initial = await api.initial().catch(() => null);
if (!initial) {
	$("state").textContent = "Профиль недоступен";
	$("status").textContent =
		"Не удалось открыть профиль. Перезапусти Invoke из трея.";
	document.body.dataset.state = "ERROR";
	$("talk").disabled =
		$("chat").disabled =
		$("mute").disabled =
		$("options").disabled =
			true;
	$("hide").onclick = () => void api.hide();
} else initialize();

function initialize() {
	let attachment = null;
	let agentMode = false;
	let view = "home",
		previousView = "home",
		state,
		frame,
		wakeEdited = false,
		spaceHeld = false;
	let connection = initial.connection,
		settingsVisit = 0,
		providerTouched = false;
	let latest = initial.history,
		page = null,
		memories = initial.memories,
		pending = null,
		draftNode;
	const motion = matchMedia("(prefers-reduced-motion: reduce)");
	const form = $("prefs"),
		fields = form.elements,
		tabs = [...document.querySelectorAll(".preferences-tabs [role=tab]")];
	let settingsTab = tabs[0];
	const labels = {
		IDLE: "На связи",
		LISTENING: "Слушаю",
		TRANSCRIBING: "Распознаю речь",
		THINKING: "Модель отвечает",
		PROCESSING: "Выполняю",
		OUTPUT: "Озвучка",
		SPEAKING: "Говорю",
		SUCCESS: "Готово",
		ERROR: "Нужна проверка",
		SLEEP: "Не беспокоить",
	};
	const orb = animate($("sphere"), () => ({
		state: state?.phase ?? "IDLE",
		meter: state?.meter,
		sensitivity: state?.settings.sensitivity ?? 1,
		visible: Boolean(state?.visible),
		panel: view,
	}));
	const session = createSession(api, initial, {
		changed(next) {
			state = next;
			document.body.dataset.visible = next.visible ? "on" : "off";
			const alias = next.settings.name === productName ? "" : next.settings.name;
			if ($("title").textContent !== alias) $("title").textContent = alias;
			if (!frame) frame = requestAnimationFrame(render);
			orb.refresh();
		},
		wake(wasHidden) {
			if (wasHidden || view === "dialog") select("home");
		},
		request(text) {
			page = null;
			pending = { text };
			if (view === "dialog") showHistory(true);
		},
		response(exchange) {
			latest = [...latest, exchange.user, exchange.answer].slice(-80);
			pending = null;
			if (view === "dialog" && !page) showHistory(true);
		},
		error(problem) {
			if (!pending) return;
			pending.error = problem;
			if (view === "dialog" && !page) showHistory(true);
		},
		cancelled() {
			pending = null;
			if (view === "dialog" && !page) showHistory(true);
		},
	});

	function render() {
		frame = 0;
		const {
			settings,
			phase,
			detail,
			step,
			mode,
			mic,
			voice,
			draft,
			caption,
			final,
			notice,
			reminder,
			route,
		} = state;
		if (document.body.dataset.state !== phase)
			document.body.dataset.state = phase;
		document.body.dataset.glow =
			phase === "SPEAKING" || phase === "LISTENING" ? "active" : "";
		const showingReply = ["THINKING", "OUTPUT", "SPEAKING", "SUCCESS"].includes(
			phase,
		);
		const status = (showingReply && (final || draft)) || detail;
		if ($("status").textContent !== status) $("status").textContent = status;
		const label =
			phase === "PROCESSING"
				? detail
				: phase === "THINKING" && route === "local"
					? "Локальная модель"
					: labels[phase];
		if ($("state").textContent !== label) $("state").textContent = label;
		$("steps").textContent =
			step?.total > 1 ? `${step.index}/${step.total}` : "";
		const talking = $("caption");
		if (caption && (talking.hidden || talking.textContent !== caption)) {
			talking.textContent = caption;
			if (!motion.matches) {
				for (const animation of talking.getAnimations()) animation.cancel();
				talking.animate(
					[
						{ opacity: 0.25, transform: "translateY(3px)" },
						{ opacity: 1, transform: "none" },
					],
					{ duration: 165, easing: "ease-out" },
				);
			}
		}
		talking.hidden = !caption;
		$("status").classList.toggle("audible", !!caption);
		$("notice").hidden = !notice || notice === status;
		$("notice").textContent = notice;
		$("reminder").hidden = !reminder;
		if ($("reminder").textContent !== reminder)
			$("reminder").textContent = reminder;
		$("talk").textContent =
			mode === "manual" || mode === "listen"
				? "Завершить"
				: mode === "answer"
					? "Прервать"
					: "Говорить";
		const mute = $("mute");
		mute.setAttribute("aria-pressed", String(!settings.muted));
		mute.title = settings.muted ? "Включить микрофон" : "Отключить микрофон";
		const micStatus = settings.muted
			? "off"
			: mic
				? "live"
				: voice
					? "ready"
					: "unavailable";
		mute.dataset.mic = micStatus;
		$("activity").textContent = {
			off: "Выключен",
			live: "Слушает",
			ready: "На паузе",
			unavailable: "Нет связи",
		}[micStatus];
		$("interrupt").hidden = mode !== "answer";
		const chatStatus =
			reminder || (mode === "answer" ? (step ? detail : label) : notice);
		if ($("dialogStatus").textContent !== chatStatus)
			$("dialogStatus").textContent = chatStatus;
		if (
			draftNode &&
			draftNode.textContent !== (pending?.error || draft || "Готовлю ответ…")
		) {
			const follow =
				$("transcript").scrollHeight -
					$("transcript").scrollTop -
					$("transcript").clientHeight <
				54;
			draftNode.textContent = pending?.error || draft || "Готовлю ответ…";
			if (follow) scrollLatest();
		}
	}
	function bubble(role, text) {
		const article = document.createElement("article");
		article.className = "bubble";
		article.dataset.role = role;
		const small = document.createElement("small"),
			p = document.createElement("p");
		small.textContent = role === "user" ? "Ты" : state.settings.name;
		p.textContent = text;
		article.append(small, p);
		return article;
	}
	function scrollLatest() {
		$("transcript").scrollTop = $("transcript").scrollHeight;
	}
	function showHistory(follow = false) {
		const list = $("history");
		const rows = page ?? latest;
		draftNode = undefined;
		list.replaceChildren(...rows.map((item) => bubble(item.role, item.text)));
		if (!page && pending) {
			const reply = bubble(
				"assistant",
				pending.error || state.draft || "Готовлю ответ…",
			);
			if (pending.error) reply.dataset.error = "";
			draftNode = reply.lastElementChild;
			list.append(bubble("user", pending.text), reply);
		} else if (!rows.length) {
			const empty = document.createElement("p");
			empty.className = "empty";
			empty.textContent = "Начни разговор или попроси выполнить действие.";
			list.append(empty);
		}
		$("older").hidden = rows.length < (page ? 50 : 80);
		$("latest").hidden = !page;
		if (follow) scrollLatest();
		else $("transcript").scrollTop = 0;
	}
	function showMemories() {
		const container = $("memories");
		container.replaceChildren(
			...memories.map((item) => {
				const row = document.createElement("article"),
					label = document.createElement("span"),
					button = document.createElement("button");
				label.textContent = item.text;
				button.textContent = "Удалить";
				button.onclick = async () => {
					try {
						memories = await api.forget(item.id);
						showMemories();
					} catch (error) {
						notify(errorText(error), true);
					}
				};
				row.append(label, button);
				return row;
			}),
		);
		if (!memories.length)
			container.textContent = "Сохранённых фактов пока нет.";
	}
	async function devices() {
		const available = await navigator.mediaDevices
			.enumerateDevices()
			.catch(() => []);
		for (const [name, kind] of [
			["microphone", "audioinput"],
			["output", "audiooutput"],
		]) {
			const field = fields[name];
			const selected = field.value || state.settings[name];
			field.replaceChildren(new Option("Системное устройство", ""));
			for (const device of available.filter(
				(item) =>
					item.kind === kind && item.deviceId && item.deviceId !== "default",
			))
				field.add(new Option(device.label || "Устройство", device.deviceId));
			if (
				selected &&
				![...field.options].some((option) => option.value === selected)
			)
				field.add(new Option("Сохранённое устройство", selected));
			field.value = selected;
		}
	}
	function notify(message = "", error = false) {
		const field = $("prefError");
		field.textContent = message;
		field.hidden = !message;
		field.toggleAttribute("data-error", error);
	}
	function selectSettings(tab, focus = false) {
		settingsTab = tab;
		for (const item of tabs) {
			const selected = item === tab;
			item.setAttribute("aria-selected", String(selected));
			item.tabIndex = selected ? 0 : -1;
			$(item.getAttribute("aria-controls")).hidden = !selected;
		}
		document.querySelector(".preferences").scrollTop = 0;
		if (focus) tab.focus();
	}
	function showProvider() {
		const selected = fields.provider.value;
		const automatic = selected === "auto";
		const base = fields.apiBase.value.trim().replace(/\/$/u, "");
		const reusesKey = Boolean(
			connection.key && base && base === connection.base,
		);
		$("providerFields").hidden = automatic;
		fields.apiBase.disabled = automatic;
		fields.apiBase.readOnly = Boolean(providers[selected]);
		fields.apiKey.disabled = automatic;
		fields.apiKey.placeholder = reusesKey
			? "Ключ уже подключён"
			: "Вставь ключ провайдера";
		fields.model.placeholder =
			automatic && !connection.manual && connection.model
				? connection.model
				: "Автоматически";
		$("llmStatus").textContent = automatic
			? connection.manual
				? "При сохранении будут использованы файл или системные переменные."
				: connection.key && connection.base
					? `Ключ подключён · ${new URL(connection.base).hostname}`
					: connection.router
						? "Free-LLM · прямой API пока не задан"
						: "Укажи подключение для диалога."
			: reusesKey
				? "Ключ для этого адреса подключён."
				: "Для этого адреса нужен свой ключ API.";
		showRecognition();
	}
	function showRecognition() {
		$("asrStatus").textContent = fields.asrProvider.value === "cloudru"
			? connection.gigaAsr
				? "GigaASR использует лимит ключа Cloud.ru."
				: "Для GigaASR подключи Cloud.ru на вкладке API."
			: "Fish Audio Transcribe 2 Pro";
	}
	function setConnection(next, reset = false) {
		connection = next;
		$("localStatus").textContent = connection.local
			? connection.vision
				? "Локальная Qwen читает изображения. Запускается по запросу."
				: "Qwen установлена для работы с текстом."
			: "Локальная модель пока не установлена.";
		if (reset) {
			fields.provider.value = connection.manual
				? (Object.keys(providers).find(
						(key) => providers[key].base === connection.base,
					) ?? "custom")
				: "auto";
			fields.apiBase.value = connection.base;
			fields.apiKey.value = fields.fishKey.value = "";
			fields.useFileFish.checked = false;
		}
		$("fishStatus").textContent = connection.fish
			? "Ключ подключён"
			: "Нужен ключ Fish Audio";
		fields.fishKey.placeholder = connection.fish
			? "Введи для замены"
			: "Вставь ключ Fish Audio";
		$("fileFish").hidden = !connection.savedFish;
		showProvider();
	}
	function select(next) {
		if (next === view) return;
		if (next === "settings") previousView = view;
		view = next;
		document.body.dataset.panel = view;
		$("options").setAttribute("aria-expanded", String(view === "settings"));
		resetPointer();
		for (const id of ["home", "settings", "dialog"]) $(id).hidden = next !== id;
		orb.refresh();
		if (view === "dialog") {
			showHistory(true);
			$("message").focus();
		} else if (view === "settings") {
			wakeEdited = false;
			providerTouched = false;
			const visit = ++settingsVisit;
			notify();
			for (const el of form.elements) {
				if (!el.name || !(el.name in state.settings)) continue;
				if (el.type === "checkbox") el.checked = state.settings[el.name];
				else el.value = state.settings[el.name];
			}
			setConnection(connection, true);
			selectSettings(settingsTab, true);
			void devices();
			showMemories();
			void api
				.initial()
				.then((s) => {
					memories = s.memories;
					if (view !== "settings" || visit !== settingsVisit) return;
					setConnection(s.connection, !providerTouched);
					showMemories();
				})
				.catch((error) => {
					if (view === "settings" && visit === settingsVisit)
						notify(errorText(error), true);
				});
		} else {
			$("talk").focus();
		}
	}
	function confirmDelete(title, detail) {
		const modal = $("confirm");
		$("confirmTitle").textContent = title;
		$("confirmDetail").textContent = detail;
		modal.returnValue = "";
		modal.showModal();
		return new Promise((resolve) =>
			modal.addEventListener(
				"close",
				() => resolve(modal.returnValue === "allow"),
				{ once: true },
			),
		);
	}
	async function erase(all) {
		if (
			!(await confirmDelete(
				all ? "Сбросить настройки?" : "Удалить переписку?",
				all
					? "Будут удалены переписка, факты, таймеры и настройки профиля."
					: "Все сообщения будут удалены с этого компьютера.",
			))
		)
			return;
		session.reset();
		try {
			if (!(await api.clear(all))) return;
			if (all) location.reload();
			else {
				latest = [];
				page = null;
				pending = null;
				showHistory();
				session.start();
			}
		} catch (error) {
			if (all) notify(errorText(error), true);
			else $("dialogStatus").textContent = errorText(error);
			session.start();
		}
	}
	$("shortcut").hidden = !initial.shortcut;
	$("options").onclick = () =>
		select(view === "settings" ? previousView : "settings");
	$("chat").onclick = () => select("dialog");
	for (const button of document.querySelectorAll(".back"))
		button.onclick = () => select(view === "settings" ? previousView : "home");
	$("hide").onclick = () => void api.hide();
	$("talk").onclick = () =>
		state.mode === "answer" ? session.stop() : session.manual();
	$("interrupt").onclick = () => session.stop();
	$("mute").onclick = async () => {
		const button = $("mute");
		button.disabled = true;
		try {
			session.settings(await api.settings({ muted: !state.settings.muted }));
		} catch {
			$("status").textContent = "Не удалось изменить состояние микрофона.";
		} finally {
			button.disabled = false;
		}
	};
	$("clear").onclick = () => void erase(false);
	$("reset").onclick = () => void erase(true);
	$("older").onclick = async () => {
		const button = $("older");
		button.disabled = true;
		const first = (page ?? latest)[0];
		try {
			const older = first ? await api.older(first.id) : [];
			if (older.length) {
				page = older;
				showHistory();
			} else button.hidden = true;
		} catch {
			$("dialogStatus").textContent = "Не удалось загрузить историю.";
		} finally {
			button.disabled = false;
		}
	};
	$("latest").onclick = () => {
		page = null;
		showHistory(true);
	};
	function updateComposer() {
		const input = $("message");
		$("send").disabled = !attachment && !input.value.trim();
		input.required = !attachment;
		input.placeholder = agentMode
			? "Опиши задачу…"
			: attachment
				? "Что узнать из файла?"
				: "Напиши сообщение…";
		$("agentMode").setAttribute("aria-pressed", String(agentMode));
		$("attachmentChip").hidden = !attachment;
		$("attachmentName").textContent = attachment?.name ?? "";
		$("attachmentName").title = attachment?.name ?? "";
	}
	$("agentMode").onclick = () => {
		agentMode = !agentMode;
		updateComposer();
		$("message").focus();
	};
	$("attachFile").onclick = async () => {
		const button = $("attachFile");
		button.disabled = true;
		try {
			const pick = await api.attachFile();
			if (pick) {
				if (attachment) void api.detachFile(attachment.id);
				attachment = pick;
				updateComposer();
				if (view === "dialog") $("message").focus();
			}
		} catch (error) {
			$("dialogStatus").textContent = errorText(error);
		} finally {
			button.disabled = false;
		}
	};
	$("removeAttachment").onclick = () => {
		if (attachment) void api.detachFile(attachment.id);
		attachment = null;
		updateComposer();
		$("message").focus();
	};
	$("compose").onsubmit = (event) => {
		event.preventDefault();
		const input = $("message"),
			text =
				input.value.trim() ||
				(attachment
					? "Прочитай приложенный файл и кратко объясни содержимое."
					: "");
		if (!text) return;
		const file = attachment?.id;
		const request =
			agentMode &&
			!/^(?:в режиме агента|режим агента|агент|agent)[\s:,.—-]/iu.test(text)
				? `Агент: ${text}`
				: text;
		input.value = "";
		attachment = null;
		agentMode = false;
		updateComposer();
		session.text(request, file);
	};
	$("message").oninput = updateComposer;
	$("message").onkeydown = (event) => {
		if (event.key === "Enter" && !event.shiftKey && !event.isComposing) {
			event.preventDefault();
			$("compose").requestSubmit();
		}
	};
	fields.wakeEnabled.onchange = () => {
		wakeEdited = true;
	};
	fields.name.oninput = () => {
		if (!wakeEdited)
			fields.wakeEnabled.checked =
				fields.name.value.trim() !== state.settings.name ||
				state.settings.wakeEnabled;
	};
	for (const tab of tabs) tab.onclick = () => selectSettings(tab, true);
	$("tab-api").parentElement.onkeydown = (event) => {
		const current = tabs.indexOf(settingsTab);
		const keys = {
			ArrowRight: (current + 1) % tabs.length,
			ArrowLeft: (current + tabs.length - 1) % tabs.length,
			Home: 0,
			End: tabs.length - 1,
		};
		if (!(event.key in keys)) return;
		event.preventDefault();
		selectSettings(tabs[keys[event.key]], true);
	};
	for (const field of [
		fields.apiKey,
		fields.fishKey,
		fields.useFileFish,
		fields.model,
	])
		field.addEventListener("input", () => {
			providerTouched = true;
		});
	fields.provider.onchange = () => {
		providerTouched = true;
		const selected = fields.provider.value;
		fields.apiBase.value = providers[selected]?.base ?? connection.base;
		fields.apiKey.value = "";
		const same =
			connection.manual === (selected !== "auto") &&
			fields.apiBase.value === connection.base;
		fields.model.value = same
			? state.settings.model
			: (providers[selected]?.model ?? "");
		showProvider();
	};
	fields.apiBase.oninput = () => {
		providerTouched = true;
		fields.apiKey.value = "";
		showProvider();
	};
	fields.asrProvider.onchange = showRecognition;
	form.onsubmit = async (event) => {
		event.preventDefault();
		const invalid = form.querySelector("input:invalid, select:invalid");
		if (invalid) {
			selectSettings(
				$(invalid.closest("[role=tabpanel]").getAttribute("aria-labelledby")),
			);
			invalid.reportValidity();
			return;
		}
		const patch = {};
		for (const field of fields)
			if (field.name && field.name in state.settings)
				patch[field.name] =
					field.type === "checkbox"
						? field.checked
						: field.type === "range"
							? field.valueAsNumber
							: field.value.trim();
		$("save").disabled = true;
		try {
			const next = await api.settings(patch, {
				mode: fields.provider.value === "auto" ? "auto" : "manual",
				base: fields.apiBase.value,
				key: fields.apiKey.value,
				fish: fields.fishKey.value,
				useFileFish: fields.useFileFish.checked,
			});
			fields.apiKey.value = fields.fishKey.value = "";
			connection = await api.connection().catch(() => connection);
			session.settings(next, connection.fish);
			select(previousView);
		} catch (error) {
			notify(errorText(error), true);
		} finally {
			$("save").disabled = false;
		}
	};
	$("config").onclick = () =>
		void api.config().catch((error) => notify(errorText(error), true));
	$("localFolder").onclick = () =>
		void api.localFolder().catch((error) => notify(errorText(error), true));
	$("diagnostics").onclick = () =>
		void api.diagnostics().catch((error) => notify(errorText(error), true));
	$("connect").onclick = async () => {
		$("connect").disabled = true;
		try {
			const result = await api.connect();
			if (result) {
				setConnection(await api.connection(), !providerTouched);
				session.reconnect(connection.fish);
				notify(`Подключено · ${result}`);
			}
		} catch (error) {
			notify(errorText(error), true);
		} finally {
			$("connect").disabled = false;
		}
	};
	navigator.mediaDevices.addEventListener("devicechange", () => {
		if (view === "settings") void devices();
	});
	api.onShortcut(() => {
		select("home");
		session.manual();
	});
	window.addEventListener("keydown", (event) => {
		if ($("confirm").open) return;
		if (event.key === "Escape") {
			if (view !== "home") select(view === "settings" ? previousView : "home");
			else session.stop();
		}
		if (
			event.code === "Space" &&
			view === "home" &&
			!event.repeat &&
			!event.target.closest?.("button,input,textarea")
		) {
			event.preventDefault();
			spaceHeld = true;
			session.manual();
		}
	});
	window.addEventListener("keyup", (event) => {
		if (event.code === "Space" && spaceHeld) {
			spaceHeld = false;
			session.release();
		}
	});
	window.addEventListener("blur", () => {
		resetPointer();
		if (spaceHeld) {
			spaceHeld = false;
			session.release();
		}
	});
	function releaseOrb() {
		orb.release();
		delete document.body.dataset.orbDrag;
	}
	function resetPointer() {
		releaseOrb();
		delete document.body.dataset.pointer;
		delete document.body.dataset.orbHover;
		$("latticeCamera").style.transform = "";
		orb.point(0, 0, false);
	}
	window.addEventListener(
		"pointermove",
		(event) => {
			if (view !== "home" || motion.matches) return;
			if (!(event.buttons & 1)) releaseOrb();
			const { clientX: x, clientY: y } = event;
			document.body.dataset.orbHover = orb.point(x, y) ? "on" : "";
			$("pointerGlow").style.transform = `translate(${x}px, ${y}px)`;
			const px = (x / innerWidth - 0.5) * 12;
			const py = (y / innerHeight - 0.5) * 10;
			$("latticeCamera").style.transform = `translate(${px}px, ${py}px)`;
			$("gridSignal").style.transform =
				`translate(${x + 20 - px}px, ${y + 20 - py}px)`;
			document.body.dataset.pointer = "on";
		},
		{ passive: true },
	);
	document.body.addEventListener("pointerleave", resetPointer);
	window.addEventListener("pointerup", releaseOrb);
	window.addEventListener("pointercancel", resetPointer);
	window.addEventListener(
		"pointerdown",
		(event) => {
			if (
				view !== "home" ||
				event.button !== 0 ||
				motion.matches ||
				event.target.closest?.("button, .readout, .widget-footer, .titlebar") ||
				!orb.pulse(event.clientX, event.clientY)
			)
				return;
			document.body.dataset.orbDrag = "on";
			const wave = $("clickWave");
			for (const animation of wave.getAnimations()) animation.cancel();
			const origin = `translate(${event.clientX}px, ${event.clientY}px)`;
			wave.animate(
				[
					{ transform: `${origin} scale(.12)`, opacity: 0.56 },
					{ transform: `${origin} scale(1.72)`, opacity: 0 },
				],
				{ duration: 570, easing: "cubic-bezier(.16,1,.27,1)" },
			);
			const glow = $("gridPulse");
			for (const animation of glow.getAnimations()) animation.cancel();
			glow.animate(
				[
					{ transform: `${origin} scale(.25)`, opacity: 0.8 },
					{ transform: `${origin} scale(2.6)`, opacity: 0 },
				],
				{ duration: 720, easing: "cubic-bezier(.16,1,.27,1)" },
			);
		},
		{ passive: true },
	);
	motion.addEventListener("change", () => {
		if (motion.matches) resetPointer();
		void api.reduceMotion(motion.matches);
	});
	void api.reduceMotion(motion.matches);
	session.start();
}
