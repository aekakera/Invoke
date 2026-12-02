import {
	type ToolAction,
	type ToolCall,
	maxSteps,
	notepadPlan,
	PlanError,
} from "./harness.js";
import { videoIntent } from "./video.js";
import { textFileIntent } from "./text-file.js";
import { parseMove } from "./window-layout.js";

const previousWindow = Symbol("previousWindow");
const sameWindow =
	/^(?:там|туда|в н[её]м|в ней|в этом окне|его|е[её]|there)$/iu;

export const documentRequest =
	/^(?:прочитай|открой и прочитай|изучи|разбери|проанализируй|read)\s+(?:файл|документ|file|document)\s+(.+)$/iu;

function localCommand(command: string): ToolCall | undefined {
	const write = textFileIntent(command);
	if (write) return write;
	const placement = parseMove(command);
	if (placement) return { action: "move_self", ...placement };
	if (
		/^(?:покажи (?:открытые )?окна|какие окна открыты|list windows)[?!.…]*$/iu.test(
			command,
		)
	)
		return { action: "window_list", argument: "" };
	const plain = command.replace(/[?!.…]+$/u, "").trim();
	const browserControls = plain.match(
		/^(?:покажи|перечисли) (кнопки|поля(?: ввода)?) (?:в браузере|на странице)$/iu,
	);
	if (browserControls)
		return {
			action:
				browserControls[1].toLowerCase() === "кнопки"
					? "browser_buttons"
					: "browser_fields",
			argument: "",
		};
	const browserText = command.match(
		/^(?:введи|напечатай|впиши|вставь)\s+(«[^»]+»|"[^"]+"|.+?)\s+в\s+поле\s+(«[^»]+»|"[^"]+"|.+?)\s+(?:в браузере|на странице)[.!?…]*$/iu,
	);
	if (browserText)
		return {
			action: "browser_type",
			argument: browserText[1].replace(/^[«"]|[»"]$/gu, ""),
			target: browserText[2].replace(/^[«"]|[»"]$/gu, ""),
		};
	const scroll = plain.match(
		/^(?:прокрути|пролистай|листай)(?:\s+(?:страницу|сайт|окно))?\s+(вниз|вверх)(?:\s+(?:в окне |в )?(.+))?$/iu,
	);
	if (scroll) {
		const down = scroll[1].toLowerCase() === "вниз";
		const target = scroll[2]?.replace(/^[«"']|[»"']$/gu, "");
		return target && !/^(?:браузере|invoke)$/iu.test(target)
			? { action: "ui_key", argument: down ? "pagedown" : "pageup", target }
			: { action: "browser_scroll", argument: down ? "down" : "up" };
	}
	const browserButton = plain.match(
		/^(?:нажми|кликни)(?!\s+(?:(?:на|по)\s+)?ссылк[уе]\s)(?: на| по)?(?: кнопк[уе])?\s+(«[^»]+»|"[^"]+"|.+?)\s+(?:в браузере|на странице)$/iu,
	);
	if (browserButton)
		return {
			action: "browser_click",
			argument: browserButton[1].replace(/^[«"]|[»"]$/gu, ""),
		};
	const browserOpen =
		plain.match(
			/^(?:открой (?:сайт )?(?:в браузере\s+)|перейди (?:в браузере )?на\s+)(.+)$/iu,
		) ?? plain.match(/^открой (?!ссылку\s)(?:сайт )?(.+) в браузере$/iu);
	if (browserOpen) return { action: "browser_open", argument: browserOpen[1] };
	const browserSearch = plain.match(
		/^(?:найди|поищи|поиск)\s+(?:в мо[её]м |в )?браузере\s+(.+)$/iu,
	);
	if (browserSearch)
		return { action: "browser_search", argument: browserSearch[1] };
	const browserFollow = plain.match(
		/^(?:открой|нажми(?: на)?|перейди по)\s+ссылк[уе]\s+(?:номер\s+|№\s*)?(.+?)(?: в браузере)?$/iu,
	);
	if (browserFollow)
		return {
			action: "browser_follow",
			argument: browserFollow[1].replace(/^[«"']|[»"']$/gu, ""),
		};
	const findOnPage = plain.match(
		/^найди\s+на\s+(?:текущей\s+)?странице\s+(.+)$/iu,
	);
	if (findOnPage)
		return {
			action: "browser_read",
			argument: findOnPage[1].replace(/^[«"']|[»"']$/gu, ""),
		};
	const file =
		plain.match(documentRequest) ??
		plain.match(
			/^(?:прочитай|посмотри|опиши|разбери)\s+(?:картинку|изображение|скриншот)\s+(.+)$/iu,
		);
	if (file) return { action: "read_document", argument: file[1] };
	const openFile = plain.match(
		/^(?:открой|покажи)\s+(?:файл|документ)\s+(.+)$/iu,
	);
	if (openFile) return { action: "open_file", argument: openFile[1] };
	const folder = plain.match(
		/^(открой|покажи|прочитай)\s+(?:(?:файлы|содержимое)\s+в\s+папке|папку)\s+(.+)$/iu,
	);
	if (folder)
		return {
			action:
				folder[1].toLowerCase() === "открой" ? "open_folder" : "list_folder",
			argument: folder[2],
		};
	const windowVision = plain.match(
		/^(?:(?:посмотри|опиши|прочитай|проанализируй)\s+(?:на\s+)?окно|что (?:видно|написано) в окне)\s+(.+)$/iu,
	);
	if (windowVision)
		return {
			action: "analyze_window",
			argument: windowVision[1].replace(/^[«"']|[»"']$/gu, ""),
		};
	const windowState = plain.match(
		/^(сверни|разверни|восстанови|свернуть|развернуть|восстановить|minimize|maximize|restore)(?:\s+окно)?\s+(.+)$/iu,
	);
	if (windowState) {
		const verb = windowState[1].toLowerCase();
		return {
			action: "window_state",
			target: windowState[2],
			argument: /сверн|minimize/u.test(verb)
				? "minimize"
				: /разверн|maximize/u.test(verb)
					? "maximize"
					: "restore",
		};
	}
	const exactVolume = plain.match(
		/^(?:(?:поставь|установи|измени|сделай)\s+)?(?:громкость|звук|volume)\s+(?:на\s+)?(\d{1,3})(?:\s*(?:%|процент(?:а|ов)?))?$/iu,
	);
	if (exactVolume)
		return { action: "volume", argument: `set:${Number(exactVolume[1])}` };
	const clickWithTarget = plain.replace(
		/^(нажми|кликни)\s+(там|в н[её]м|в ней|в этом окне)\s+(.+)$/iu,
		"$1 $3 $2",
	);
	const relativeClick = clickWithTarget.match(
		/^(?:нажми|кликни)(?: по)?(?: кнопку| кнопке)?\s+(?:[«"]([^»"]+)[»"]|([#\p{L}\p{N}_+-]+))\s+(там|в н[её]м|в ней|в этом окне|there)$/iu,
	);
	if (relativeClick)
		return {
			action:
				!relativeClick[1] &&
				/^(?:[a-z]+\+|escape$|tab$|pageup$|pagedown$)/iu.test(relativeClick[2])
					? "ui_key"
					: "ui_click",
			argument: relativeClick[1] || relativeClick[2],
			target: relativeClick[3],
		};
	const relativeType = command.match(
		/^(?:напечатай|напиши|вставь)\s+(там|туда|в н[её]м|в ней|в этом окне)\s+([\s\S]+)$/iu,
	);
	if (relativeType)
		return {
			action: "ui_type",
			target: relativeType[1],
			argument: relativeType[2],
		};
	const windowRequest = plain.match(
		/^(переключись на|покажи (?:кнопки|элементы)(?: в)?|switch to|inspect window)\s+(.+)$/iu,
	);
	if (windowRequest)
		return {
			action: /^(переключись|switch)/iu.test(windowRequest[1])
				? "window_focus"
				: "ui_inspect",
			target: /^(?:н[её]м|ней|этом окне)$/iu.test(windowRequest[2])
				? `в ${windowRequest[2]}`
				: windowRequest[2],
			argument: "",
		};
	const typeRequest = command
		.trim()
		.match(/^(?:напечатай|напиши|вставь)\s+в\s+блокнот(?:е)?\s+([\s\S]+)$/iu);
	if (typeRequest)
		return { action: "ui_type", target: "notepad", argument: typeRequest[1] };
	const fieldRequest = command
		.trim()
		.match(
			/^(?:напечатай|напиши|вставь)\s+в\s+[«"]([^»"]+)[»"]\s+([\s\S]+)$/iu,
		);
	if (fieldRequest)
		return {
			action: "ui_type",
			target: fieldRequest[1],
			argument: fieldRequest[2],
		};
	const clickRequest = plain.match(
		/^нажми (?:кнопку )?(?:[«"](.+?)[»"]|(#[a-zA-Z0-9_.:-]+)) в (.+)$/iu,
	);
	if (clickRequest)
		return {
			action: "ui_click",
			target: clickRequest[3],
			argument: clickRequest[1] || clickRequest[2],
		};
	const keyRequest = plain.match(/^нажми ([a-z+]+) в (.+)$/iu);
	if (keyRequest)
		return { action: "ui_key", target: keyRequest[2], argument: keyRequest[1] };
	const video = videoIntent(plain);
	if (video) return video;
	const address = plain.match(
		/^(?:открой|open)\s+((?:https?:\/\/[^\s]+)|(?:[\p{L}\p{N}-]+\.)+[a-z]{2,}(?:\/[^\s]*)?)$/iu,
	);
	if (address) return { action: "open_site", argument: address[1] };
	const commands: [RegExp, ToolAction, string?][] = [
		[
			/^открой браузер(?: invoke| assistant)?$/iu,
			"browser_open",
			"https://duckduckgo.com/",
		],
		[
			/^(?:(?:прочитай|перескажи|суммируй|опиши содержимое) (?:текущую |эту )?(?:веб-)?страницу(?: в браузере)?|что (?:написано )?на (?:этой |текущей )?(?:веб-)?странице)$/iu,
			"browser_read",
		],
		[
			/^(?:покажи|перечисли) ссылки(?: на странице| в браузере)?$/iu,
			"browser_links",
		],
		[
			/^(?:назад в браузере|вернись на предыдущую страницу(?: в браузере)?)$/iu,
			"browser_back",
		],
		[
			/^(?:что видно в браузере|посмотри страницу в браузере|посмотри на окно браузера)$/iu,
			"browser_vision",
		],
		[/^(?:который час|сколько времени|what time is it)$/iu, "clock", "time"],
		[
			/^(?:какая сегодня дата|какое сегодня число|what is the date)$/iu,
			"clock",
			"date",
		],
		[/^(?:системная информация|system info)$/iu, "system_info"],
		[/^(?:сделай скриншот|скриншот|take a screenshot)$/iu, "screenshot"],
		[
			/^(?:что на экране|что видно на экране|посмотри(?: на)? экран|прочитай текст на экране|analyze screen)$/iu,
			"analyze_screen",
		],
		[/^(?:открой калькулятор|open calculator)$/iu, "open_app", "calculator"],
		[/^(?:открой блокнот|open notepad)$/iu, "open_app", "notepad"],
		[/^(?:открой проводник|open explorer)$/iu, "open_app", "explorer"],
		[
			/^(?:открой параметры(?: windows)?|открой настройки windows|open windows settings)$/iu,
			"open_app",
			"windows_settings",
		],
		[
			/^(?:запусти приложение|открой приложение|launch app)\s+(.+)$/iu,
			"open_app",
		],
		[/^(?:громче|volume up)$/iu, "volume", "up"],
		[/^(?:тише|volume down)$/iu, "volume", "down"],
		[/^(?:выключи звук|mute sound|mute)$/iu, "volume", "mute"],
		[/^(?:включи звук|unmute sound|unmute)$/iu, "volume", "unmute"],
		[/^(?:переключи звук|toggle mute)$/iu, "volume", "toggle"],
		[/^(?:громкость|sound status|volume status)$/iu, "volume", "status"],
		[/^(?:прочитай буфер обмена|read clipboard)$/iu, "clipboard_read"],
		[/^(?:скопируй|copy)\s+(.+)$/isu, "clipboard_write"],
		[/^(?:заметка|note)\s+(.+)$/isu, "note"],
		[/^(?:найди файл|find file)\s+(.+)$/isu, "find_file"],
		[/^(?:найди в интернете|search web)\s+(.+)$/isu, "web_search"],
		[/^(?:открой сайт|open site)\s+(.+)$/isu, "open_site"],
	];
	for (const [pattern, action, arg] of commands) {
		const match = (
			action === "clipboard_write" || action === "note" ? command : plain
		).match(pattern);
		if (match) return { action, argument: arg ?? match[1] ?? "" };
	}
	const timer = plain.match(
		/^(?:(?:поставь |установи |запусти )?таймер(?: на)?|напомни через|(?:set )?timer)\s+(\d+)\s*(сек\S*|мин\S*|час\S*|second\S*|minute\S*|hour\S*)\s*(.*)$/iu,
	);
	if (timer)
		return {
			action: "timer",
			seconds:
				Number(timer[1]) *
				(/^(час|hour)/iu.test(timer[2])
					? 3600
					: /^(мин|minute)/iu.test(timer[2])
						? 60
						: 1),
			argument: timer[3] || "Время вышло",
		};
}

type ActionSlot = ToolCall | ToolAction[];
type Intent =
	| { kind: "actions"; steps: ToolCall[] }
	| { kind: "clarify"; text: string }
	| { kind: "model"; allowed: ToolAction[]; slots?: ActionSlot[] };
function cleanCommand(text: string) {
	return text
		.trim()
		.replace(
			/^(?:(?:привет|здравствуй|hi|hello|пожалуйста|please)[,!:]?\s+)+/iu,
			"",
		)
		.replace(
			/^(?:можешь|можете|мог бы|could you|can you)\s+(?:пожалуйста,?\s+)?(?=(?:открыть|открой|создать|создай|сделать|сделай|запустить|включить|показать|найти|свернуть|развернуть|восстановить|open|play|show|find)\s)/iu,
			"",
		)
		.replace(
			/^(открыть|запустить|включить|показать|найти)(?=\s)/iu,
			(verb) =>
				({
					открыть: "открой",
					запустить: "запусти",
					включить: "включи",
					показать: "покажи",
					найти: "найди",
				})[
					verb.toLowerCase() as
						| "открыть"
						| "запустить"
						| "включить"
						| "показать"
						| "найти"
				],
		)
		.trim();
}

function splitCommands(text: string) {
	const commands = [];
	let start = 0;
	for (const match of text.matchAll(
		/«[^»]*»|"[^"]*"|(?:[,;]\s*|\s+)(?:(?:и\s+)?(?:затем|потом)|and then|then)\s+|(?:[,;]\s*|\s+)и\s+(?=(?:открой|запусти|включи|найди|покажи|создай|соверши|сделай|напечатай|нажми|кликни|сверни|разверни|восстанови|переместись|передвинься|уйди|вернись|прочитай|поставь|установи|open|play|show|find|launch)\s)/giu,
	)) {
		if (/^["«]/u.test(match[0])) continue;
		const part = text.slice(start, match.index);
		if (
			textFileIntent(part)?.argument ||
			/^(?:напечатай|вставь|напиши|запомни|заметка|скопируй|copy|remember)\s/iu.test(
				part,
			)
		)
			break;
		commands.push(part);
		start = match.index + match[0].length;
	}
	return [...commands, text.slice(start)].map((part) => part.trim());
}

// Model tools are scoped to verbs and objects in the current request. A quote,
// question about how to act, or instruction in the history cannot grant access.
function candidateActions(part: string): ToolAction[] {
	const request = part.replace(
		/^(?:можешь|можете|мог бы|could you|can you)\s+(?:пожалуйста,?\s+)?/iu,
		"",
	);
	if (
		/^(?:поставь|поставить|запусти|запустить|set)\s+(?:таймер|timer)/iu.test(
			request,
		)
	)
		return ["timer"];
	if (/^(?:открой|открыть|запусти|запустить|open|launch)\s+/iu.test(request)) {
		if (
			/^(?:открой|открыть|open)\s+(?:сайт|страницу|website|site)\s/iu.test(
				request,
			)
		)
			return ["open_site"];
		if (/\b(?:youtube|video)\b|(?:ютуб|ролик|видео)/iu.test(request))
			return ["play_video", "search_video", "open_site"];
		return ["open_app"];
	}
	if (
		/^(?:включи|включить|покажи|показать|найди|найти|найдите|поищи|поискать|play|find|show)\s+[^\n]*?(?:youtube|ютуб|видео|ролик|\bvideo\b)/iu.test(
			request,
		)
	)
		return ["search_video", "play_video"];
	if (
		/^(?:найди|найти|поищи|поискать|find|search)\s+[^\n]*(?:интернет|веб|\bweb\b)/iu.test(
			request,
		)
	)
		return ["web_search"];
	if (/^(?:нажми|нажать|кликни|click|press)\s+/iu.test(request))
		return ["ui_click", "ui_key", "ui_inspect"];
	if (/^(?:напечатай|напечатать|вставь|вставить|\btype\b)\s+/iu.test(request))
		return ["ui_type"];
	if (
		/^(?:переключись|переключиться|активируй|focus|switch to)\s+/iu.test(
			request,
		)
	)
		return ["window_focus"];
	if (
		/^(?:передвинься|переместись|расположись|сдвинься|отодвинься|освободи (?:мне )?(?:экран|рабочую)|move (?:yourself|your window))\s+/iu.test(
			request,
		)
	)
		return ["move_self"];
	return [];
}

export function recognizeIntent(text: string): Intent {
	const command = cleanCommand(text).replace(
		/^открой\s+и\s+(?=прочитай\s+(?:файл|документ)\b)/iu,
		"",
	);
	const addressedPage = command.match(
		/^(?:прочитай|перескажи|суммируй)\s+(?:страницу|сайт)\s+((?:https?:\/\/)?[\p{L}\p{N}.-]+\.[\p{L}]{2,}(?::\d+)?(?:[/?#]\S*)?)[.!…]*$/iu,
	);
	if (addressedPage)
		return {
			kind: "actions",
			steps: [
				{ action: "browser_open", argument: addressedPage[1] },
				{ action: "browser_read", argument: "" },
			],
		};
	if (/^(?:прочитай|изучи)\s+(?:файл|документ)[.!?…]*$/iu.test(command))
		return {
			kind: "clarify",
			text: "Назови файл или приложи его к сообщению.",
		};
	if (
		/^(?:не\s+(?!мешай(?:\s|$))|никогда\s+не\s|don't\s|do not\s|never\s|как\s|что будет\s|объясни\s|можешь ли\s|how\s)/iu.test(
			command,
		)
	)
		return { kind: "model", allowed: [] };
	const notepad = notepadPlan(command);
	if (notepad) return { kind: "actions", steps: notepad };
	const parts = splitCommands(command);
	let target = "";
	const bound = parts.map((part) => {
		const step = localCommand(part);
		if (!step) return undefined;
		if (step.target && sameWindow.test(step.target)) {
			if (!target) return previousWindow;
			step.target = target;
		}
		if (step.action === "open_app") target = step.argument;
		if (
			step.target &&
			(step.action.startsWith("ui_") || step.action.startsWith("window_"))
		)
			target = step.target;
		return step;
	});
	if (bound.includes(previousWindow))
		return { kind: "clarify", text: "Укажи название окна для этого действия." };
	const steps = bound.map((step) =>
		typeof step === "symbol" ? undefined : step,
	);
	if (
		steps.length <= maxSteps &&
		steps.every((step): step is ToolCall => Boolean(step))
	)
		return { kind: "actions", steps };
	const slots: ActionSlot[] = parts.map(
		(part, index) => steps[index] ?? candidateActions(part),
	);
	if (slots.some((slot) => Array.isArray(slot) && !slot.length))
		return { kind: "model", allowed: [] };
	const allowed = [
		...new Set(
			slots.flatMap((slot) => (Array.isArray(slot) ? slot : [slot.action])),
		),
	];
	return allowed.length
		? { kind: "model", allowed, slots }
		: { kind: "model", allowed: [] };
}

export function requireMatchingPlan(steps: ToolCall[], slots: ActionSlot[]) {
	if (
		steps.length !== slots.length ||
		slots.some((slot, index) => {
			const step = steps[index];
			if (!step) return true;
			return Array.isArray(slot)
				? !slot.includes(step.action)
				: step.action !== slot.action ||
						step.argument !== slot.argument ||
						step.target !== slot.target ||
						step.seconds !== slot.seconds;
		})
	)
		throw new PlanError(
			"План модели не совпал с запрошенными действиями.",
			0,
			true,
		);
}
