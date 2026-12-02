import { openRecorder, play } from "./audio.js";
import { captionTrack } from "./captions.js";
import { matchAddress, wakeNames } from "../dist/shared/identity.js";

export function errorText(error) {
	return String(error?.message ?? error)
		.replace(/^.*?Error invoking remote method '[^']+': (Error: )?/, "")
		.replace(/^fetch failed$/iu, "Сервис недоступен. Проверь подключение.");
}

const toolLabels = {
	browser_open: "Открываю страницу",
	browser_search: "Ищу в браузере",
	browser_read: "Читаю страницу",
	browser_links: "Смотрю ссылки",
	browser_buttons: "Смотрю кнопки страницы",
	browser_fields: "Смотрю поля страницы",
	browser_click: "Нажимаю кнопку в браузере",
	browser_type: "Заполняю поле",
	browser_scroll: "Прокручиваю страницу",
	browser_follow: "Перехожу по ссылке",
	browser_back: "Возвращаюсь на страницу",
	browser_vision: "Смотрю окно браузера",
	open_app: "Запускаю приложение",
	open_site: "Передаю адрес браузеру",
	web_search: "Открываю поиск",
	play_video: "Подбираю ролик YouTube",
	play_recommendation: "Смотрю главную YouTube",
	search_video: "Ищу на YouTube",
	ui_type: "Ввожу текст",
	window_focus: "Переключаю окно",
	window_state: "Меняю состояние окна",
	ui_inspect: "Ищу элементы окна",
	ui_click: "Нажимаю элемент",
	move_self: "Перемещаю окно",
	timer: "Ставлю таймер",
	read_document: "Читаю документ",
	open_file: "Открываю файл",
	list_folder: "Смотрю содержимое папки",
	open_folder: "Открываю папку",
	create_text_file: "Создаю текстовый файл",
	analyze_screen: "Подготавливаю снимок экрана",
	analyze_window: "Подготавливаю снимок окна",
};

export function createSession(api, initial, events) {
	let state = {
		settings: initial.settings,
		voice: initial.fish,
		visible: initial.visible,
		phase: "IDLE",
		detail: "На связи.",
		draft: "",
		caption: "",
		final: "",
		notice: "",
		mic: false,
		meter: null,
		mode: null,
		step: null,
		route: "",
		reminder: "",
	};
	let current, retryTimer, wakeError, reminderTimer;
	let failures = 0;
	const readyAudio = api.readyAudio().catch(() => null);
	const update = (patch) => {
		state = { ...state, ...patch };
		events.changed(state);
	};
	function phase(value, detail, patch = {}) {
		update({ phase: value, detail, caption: "", ...patch });
	}
	function backgroundAllowed() {
		const settings = state.settings;
		return settings.wakeEnabled && !settings.muted && !settings.dnd;
	}
	function idle(detail = "") {
		if (current) return;
		if (wakeError && backgroundAllowed()) {
			phase("ERROR", wakeError, {
				mode: null,
				mic: false,
				meter: null,
				step: null,
			});
			return;
		}
		const settings = state.settings;
		const failed = state.phase === "ERROR" && !!state.notice;
		phase(
			settings.dnd ? "SLEEP" : failed ? "ERROR" : detail ? "SUCCESS" : "IDLE",
			detail ||
				(failed
					? state.notice
					: settings.dnd
						? "Режим «Не беспокоить»."
						: "Готов к работе."),
			{ mode: null, mic: false, meter: null, step: null, route: "" },
		);
		if (backgroundAllowed())
			void run("wake", detail || (failed ? state.notice : ""));
	}
	function cancel() {
		if (!current) return;
		const task = current;
		current = undefined;
		task.controller.abort();
		stopPreview(task);
		void api.cancel(task.id);
		if (task.mode === "answer") events.cancelled();
		update({ mode: null, mic: false, meter: null, step: null, caption: "" });
	}
	function resetRetry() {
		clearTimeout(retryTimer);
		wakeError = undefined;
		failures = 0;
	}
	function retryWake(problem) {
		wakeError = problem;
		clearTimeout(retryTimer);
		if (
			!/сервис недоступен|network|timeout|время ожидания|HTTP (?:429|5\d\d)|сети|микрофон отключён|device/iu.test(
				problem,
			)
		)
			return;
		const delay = Math.min(30000, 1000 * 2 ** Math.min(5, failures++));
		retryTimer = setTimeout(() => {
			wakeError = undefined;
			if (!current) idle();
		}, delay);
	}
	async function recognize(task, bytes) {
		try {
			return await api.asr(task.id, bytes);
		} catch (error) {
			const message = errorText(error);
			if (/timeout|timed out/iu.test(message)) {
				const provider =
					state.settings.asrProvider === "cloudru" ? "GigaASR" : "Fish Audio";
				throw new Error(`${provider}. Истекло время ожидания распознавания.`);
			}
			throw error;
		}
	}
	async function listen(task, original, after) {
		const signal = task.controller.signal;
		if (state.settings.muted) throw new Error("Включи микрофон.");
		const available = await api.voiceAvailable();
		signal.throwIfAborted();
		if (!available)
			throw new Error(
				state.settings.asrProvider === "cloudru"
					? "Подключи Cloud.ru в настройках API."
					: "Подключи Fish Audio в настройках API.",
			);
		let waiting = original === "wake";
		const names = wakeNames(state.settings.name, state.settings.wakeAlias);
		const recorder = await openRecorder(
			state.settings.microphone,
			signal,
			() => waiting,
		);
		let acknowledgement;
		try {
			signal.throwIfAborted();
			update({ mic: true, meter: recorder.meter });
			if (!waiting) phase("LISTENING", "Слушаю.", { mode: "listen" });
			else if (!after) phase("IDLE", "Микрофон на связи.");
			const parts = [];
			while (parts.length < 3) {
				const bytes = await recorder.next(
					waiting ? 0 : original === "follow" ? 16000 : 10000,
					task.release,
				);
				signal.throwIfAborted();
				if (!bytes) break;
				if (!waiting) phase("TRANSCRIBING", "Распознаю речь…");
				const recognized = await recognize(task, bytes);
				signal.throwIfAborted();
				failures = 0;
				const address = matchAddress(recognized, names);
				if (waiting && !address) continue;
				if (waiting) {
					waiting = false;
					task.mode = "listen";
					const wasHidden = !state.visible;
					await api.reveal();
					signal.throwIfAborted();
					events.wake(wasHidden);
					phase("LISTENING", "Слушаю.", { mode: "listen", final: "" });
				}
				let text = address?.command ?? recognized;
				if (acknowledgement && !address)
					text = text.replace(/^слушаю(?:[.!,:]+\s*|$)/iu, "");
				if (text.trim()) {
					parts.push(text.trim());
					if (task.release.requested || !recorder.pending()) break;
				} else if (
					address &&
					state.settings.speak &&
					!state.settings.dnd &&
					!acknowledgement &&
					!recorder.pending()
				) {
					acknowledgement = new AbortController();
					const playback = AbortSignal.any([signal, acknowledgement.signal]);
					void readyAudio
						.then(
							(bytes) =>
								bytes &&
								!playback.aborted &&
								play(bytes.slice(0), state.settings.output, playback, () => {}),
						)
						.catch(() => {});
				} else if (!parts.length) {
					phase("LISTENING", "Слушаю.", { mode: "listen" });
				}
				if (task.release.requested) break;
			}
			return parts.join(" ");
		} finally {
			recorder.close();
			acknowledgement?.abort();
			if (current === task) update({ mic: false, meter: null });
		}
	}

	function stopPreview(task) {
		task.preview?.abort();
		if (task.speechId) void api.cancel(task.speechId);
	}
	function playingAllowed() {
		return state.settings.speak && !state.settings.dnd && state.voice;
	}
	function playLine(task, bytes, words, signal) {
		const cue = captionTrack(words);
		return play(
			bytes,
			state.settings.output,
			signal,
			(node) => {
				if (current === task) update({ meter: node });
			},
			(fraction) => {
				if (current !== task || signal.aborted) return;
				const caption = cue(fraction);
				if (state.phase !== "SPEAKING" || caption !== state.caption)
					phase("SPEAKING", "Говорю", { caption });
			},
		);
	}
	async function speakReply(task, words, usePreview) {
		if (!playingAllowed() || !words) return;
		const signal = task.controller.signal;
		let remaining = words;
		let prepared;
		if (task.firstAudio) {
			const matches = usePreview && words.startsWith(task.firstLine);
			if (!matches) stopPreview(task);
			const tail = matches ? words.slice(task.firstLine.length).trim() : "";
			if (tail)
				prepared = api.tts(task.id, tail).then(
					(bytes) => ({ bytes }),
					(error) => ({ error }),
				);
			if ((await task.firstAudio) && matches) remaining = tail;
			else prepared = undefined;
			signal.throwIfAborted();
		}
		if (!remaining) return;
		phase("OUTPUT", "Готовлю озвучку…");
		const loaded = await prepared;
		if (loaded?.error) throw loaded.error;
		const bytes = loaded?.bytes ?? (await api.tts(task.id, remaining));
		signal.throwIfAborted();
		await playLine(task, bytes, remaining, signal);
	}
	async function run(mode, value = "", file) {
		cancel();
		const task = {
			id: crypto.randomUUID(),
			controller: new AbortController(),
			mode,
			release: {},
		};
		current = task;
		const interactive = mode === "text" || mode === "manual";
		update({
			mode,
			draft: "",
			step: null,
			route: "",
			...(interactive ? { final: "", notice: "" } : {}),
		});
		const signal = task.controller.signal;
		let finished = false,
			report = "";
		try {
			const text =
				mode === "text"
					? matchAddress(
							value,
							wakeNames(state.settings.name, state.settings.wakeAlias),
						)?.command || value
					: await listen(task, mode, mode === "wake" ? value : "");
			signal.throwIfAborted();
			if (
				!text.trim() ||
				(mode !== "text" && /^(?:стоп|закончили|stop)[.!?\s]*$/iu.test(text))
			)
				return;
			task.mode = "answer";
			events.request(text);
			phase("THINKING", "Обрабатываю запрос…", {
				mode: "answer",
				notice: "",
				final: "",
			});
			const result = await api.ask(task.id, text, file);
			signal.throwIfAborted();
			finished = true;
			report = result.answer.text;
			events.response(result);
			update({ final: report, draft: "" });
			try {
				await speakReply(task, result.spoken, !result.local);
			} catch {
				signal.throwIfAborted();
				update({ notice: "Озвучка недоступна. Ответ уже на экране." });
			}
			phase("SUCCESS", report, { step: null });
		} catch (error) {
			if (signal.aborted) return;
			stopPreview(task);
			const problem = errorText(error);
			events.error(problem);
			phase("ERROR", problem, { draft: "", step: null, notice: problem });
			if (task.mode === "wake" || (mode !== "text" && task.mode === "listen"))
				retryWake(problem);
		} finally {
			if (current === task) {
				current = undefined;
				update({ mic: false, meter: null, mode: null, caption: "" });
				if (finished && mode !== "text" && backgroundAllowed() && !wakeError)
					void run("follow");
				else idle(state.phase === "ERROR" ? state.detail : report);
			}
		}
	}

	api.onRoute((id, route, early) => {
		if (current?.id !== id) return;
		current.early = early;
		phase(
			"THINKING",
			route === "local"
				? "Запускаю Qwen…"
				: route === "free"
					? "Запрашиваю модель Free-LLM…"
					: "Жду ответ модели…",
			{ route },
		);
	});
	api.onDelta((id, draft) => {
		const task = current;
		if (task?.id !== id) return;
		update({ draft });
		const words = draft.match(/^([\s\S]{9,}?[.!?])\s+\S/u)?.[1];
		if (!task.early || task.firstAudio || !words || !playingAllowed()) return;
		const preview = new AbortController();
		task.preview = preview;
		task.firstLine = words;
		task.speechId = crypto.randomUUID();
		const signal = AbortSignal.any([task.controller.signal, preview.signal]);
		task.firstAudio = (async () => {
			const bytes = await api.tts(task.speechId, words);
			signal.throwIfAborted();
			await playLine(task, bytes, words, signal);
			return !signal.aborted;
		})().catch(() => false);
	});
	api.onTool((id, step) => {
		if (current?.id !== id) return;
		current.early = false;
		stopPreview(current);
		if (step.phase === "running")
			phase("PROCESSING", toolLabels[step.action] ?? "Выполняю команду", {
				step,
			});
		else update({ step });
	});
	api.onVisibility((visible) => update({ visible }));
	api.onReminder((text) => {
		clearTimeout(reminderTimer);
		update({ reminder: `Напоминание · ${text}` });
		reminderTimer = setTimeout(() => update({ reminder: "" }), 9000);
	});
	return {
		start: () => idle(),
		manual() {
			if (current?.mode === "listen" || current?.mode === "manual") {
				current.release.requested = true;
				current.release.finish?.();
			} else {
				resetRetry();
				void run("manual");
			}
		},
		release() {
			if (current?.mode === "manual" || current?.mode === "listen") {
				current.release.requested = true;
				current.release.finish?.();
			}
		},
		text(text, file) {
			void run("text", text, file);
		},
		stop() {
			cancel();
			idle();
		},
		reset() {
			cancel();
			resetRetry();
			update({
				final: "",
				draft: "",
				caption: "",
				notice: "",
				phase: "IDLE",
				detail: "Готов к работе.",
			});
		},
		settings(next, voice = state.voice) {
			cancel();
			resetRetry();
			update({ settings: next, voice, notice: "" });
			idle();
		},
		reconnect(voice) {
			if (current?.mode === "wake") cancel();
			resetRetry();
			update({ voice, notice: "" });
			idle();
		},
	};
}
