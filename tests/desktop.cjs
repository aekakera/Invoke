const {
	app,
	BrowserWindow,
	dialog,
	screen,
	shell,
	webContents,
} = require("electron");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const { pathToFileURL } = require("node:url");
const { spawn } = require("node:child_process");
const { createServer } = require("node:http");
const project = path.resolve(__dirname, "..");
const root = process.env.JARVIS_QA_APP || project;
const out = path.join(project, ".local", "qa"),
	docs = path.join(out, "screens");
fs.mkdirSync(out, { recursive: true });
fs.mkdirSync(docs, { recursive: true });
app.setPath("userData", fs.mkdtempSync(path.join(out, "profile-")));
const testDesktop = path.join(app.getPath("userData"), "desktop");
fs.mkdirSync(testDesktop, { recursive: true });
app.setPath("desktop", testDesktop);
process.env.LOCALAPPDATA = fs.mkdtempSync(path.join(out, "local-data-"));
app.setAppPath(root);
process.env.FISH_API_KEY = "test-fixture";
process.env.LLM_BASE_URL = "https://jarvis-model.test/v1";
process.env.LLM_API_KEY = "test-fixture";
process.env.LLM_MODEL = "fixture";
app.commandLine.appendSwitch("autoplay-policy", "no-user-gesture-required");
const phrases = [
	"Hey Invoke, what is your name?",
	"<|speaker:0|> [curious] Maxa!",
	"Привет, кд.чд...",
	"Что я только что сказал?",
	"Макса, как тебя зовут?",
];
let transcriptions = 0;
const requests = [];
const external = [];
let offline = false;
let voiceDown = false;
shell.openExternal = async (url) => {
	external.push(url);
};
global.fetch = async (url, request) => {
	if (url === "https://jarvis-model.test/v1/chat/completions") {
		const { messages, tools, max_tokens } = JSON.parse(request.body);
		const content = messages.at(-1).content;
		const text = Array.isArray(content) ? content[0].text : content;
		requests.push({ text, tools, max_tokens });
		if (offline) throw new TypeError("fetch failed");
		if (
			text.includes("AGENT_FIXTURE_TASK") &&
			tools?.length &&
			!text.includes("BROWSER_SECTION_8251")
		) {
			const details = text.includes("1. Инструкция");
			return Response.json({
				choices: [
					{
						finish_reason: "tool_calls",
						message: {
							content: "",
							tool_calls: [
								{
									function: {
										name: "desktop_action",
										arguments: JSON.stringify({
											action: details ? "browser_follow" : "browser_links",
											argument: details ? "1" : "",
										}),
									},
								},
							],
						},
					},
				],
			});
		}
		if (Array.isArray(content)) {
			assert.match(content[1].image_url.url, /^data:image\/jpeg;base64,/u);
			return Response.json({
				choices: [
					{
						message: { content: "Изображение окна прочитано." },
						finish_reason: "stop",
					},
				],
			});
		}
		if (text === "Проверь отмену" || text === "Проверь переключение") {
			await sleep(650);
			request.signal.throwIfAborted();
		}
		const out = text.includes("BROWSER_SECTION_8251")
			? "Код с прочитанной страницы 8251."
			: text.includes("ATTACHED_SAMPLE_4815")
				? "Код из файла 4815."
				: /кд|как дела/iu.test(text)
					? "Всё нормально. А у тебя как?"
					: /как тебя зовут/iu.test(text)
						? "Меня зовут Maksa."
						: /только что/iu.test(text)
							? "Ты сказал: «Привет, кд.чд...»."
							: /который час/iu.test(text)
								? "Сейчас время на твоих часах."
								: text === "Проверка отсутствия озвучки"
									? "Этот ответ остаётся на экране."
									: "Модель на связи.";
		return Response.json({
			choices: [{ message: { content: out }, finish_reason: "stop" }],
		});
	}
	if (url === "https://api.fish.audio/v1/tts")
		return voiceDown
			? new Response("", { status: 429 })
			: new Response(fs.readFileSync(path.join(root, "ui/ready.mp3")));
	assert.equal(url, "https://api.fish.audio/v1/asr");
	assert.equal(request.headers.model, "transcribe-2-pro");
	assert.ok(request.body.get("audio").size > 1000);
	const index = transcriptions++;
	if (index > 0) assert.ok(request.body.getAll("keyterms").includes("Макса"));
	if (index === 1) await sleep(850);
	if (index === 2) await sleep(220);
	return Response.json({ text: phrases[index] || "" });
};
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
async function until(fn) {
	for (let n = 0; n < 150; n++) {
		const found = await fn();
		if (found) return found;
		await sleep(100);
	}
	throw Error(`Timed out waiting for ${fn.toString()}`);
}
async function checkReaderAndBrowser(ask, js) {
	const server = createServer((request, response) => {
		response.setHeader("Content-Type", "text/html; charset=utf-8");
		if (request.url === "/details")
			response.end(
				"<!doctype html><title>Страница инструкции</title><article style='min-height:1800px'><h1>Инструкция</h1><p>BROWSER_SECTION_8251</p><label for='query'>Поиск</label><input id='query' type='search'><button onclick=\"document.body.dataset.open='yes'\">Подробнее</button></article>",
			);
		else
			response.end(
				'<!doctype html><title>Тестовая страница</title><main><p>Оглавление проекта.</p><a href="/details">Инструкция</a></main>',
			);
	});
	await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
	const url = `http://127.0.0.1:${server.address().port}/`;
	const originalPicker = dialog.showOpenDialog;
	try {
		assert.match(
			(await ask(`Открой в браузере ${url}`)).answer.text,
			/Тестовая страница/u,
		);
		assert.match((await ask("Покажи ссылки")).answer.text, /1\. Инструкция/u);
		assert.match(
			(await ask("Открой ссылку 1 в браузере")).answer.text,
			/Перешёл/u,
		);
		assert.match((await ask("Прочитай страницу")).answer.text, /8251/u);
		assert.match(
			(await ask("Покажи кнопки в браузере")).answer.text,
			/Подробнее/u,
		);
		assert.match(
			(await ask("Нажми «Подробнее» в браузере")).answer.text,
			/Нажал/u,
		);
		const page = webContents
			.getAllWebContents()
			.find((contents) => contents.getURL() === `${url}details`);
		assert.equal(
			await page.executeJavaScript("document.body.dataset.open"),
			"yes",
		);
		assert.match((await ask("Покажи поля в браузере")).answer.text, /Поиск/u);
		assert.match(
			(await ask("Введи «тестовый запрос» в поле «Поиск» в браузере")).answer
				.text,
			/Заполнил поле/u,
		);
		assert.equal(
			await page.executeJavaScript("document.getElementById('query').value"),
			"тестовый запрос",
		);
		assert.match(
			(await ask("Прокрути страницу вниз")).answer.text,
			/Прокрутил/u,
		);
		assert.ok(await page.executeJavaScript("window.scrollY > 0"));
		assert.match(
			(await ask("Что видно в браузере?")).answer.text,
			/Изображение окна прочитано/u,
		);
		assert.match(
			(await ask("Назад в браузере")).answer.text,
			/Тестовая страница/u,
		);
		const agent = await ask(
			`Агент: открой ${url} и проверь инструкцию AGENT_FIXTURE_TASK`,
		);
		assert.match(agent.answer.text, /8251/u);
		assert.ok(agent.answer.text.includes(`${url}details`));
		const report = await ask(
			`Агент: открой ${url} и проверь инструкцию AGENT_FIXTURE_TASK и сохрани итог в «инструкция.txt»`,
		);
		assert.match(report.answer.text, /Создал файл/u);
		assert.match(
			fs.readFileSync(path.join(testDesktop, "инструкция.txt"), "utf8"),
			/8251/u,
		);
		const browser = BrowserWindow.getAllWindows().find((window) =>
			window.getTitle().includes("Invoke · Браузер"),
		);
		assert.ok(browser);
		assert.equal(
			await browser.webContents.executeJavaScript(
				"document.querySelector('link[rel=icon]').getAttribute('href')",
			),
			"assistant-small.png",
		);
		const testFile = path.join(app.getPath("userData"), "file-fixture.txt");
		fs.writeFileSync(testFile, "ATTACHED_SAMPLE_4815");
		dialog.showOpenDialog = async () => ({
			canceled: false,
			filePaths: [testFile],
		});
		await js(
			"document.getElementById('chat').click(); document.getElementById('attachFile').click()",
		);
		await until(() =>
			js(
				"!document.getElementById('attachmentChip').hidden && document.getElementById('attachmentName').textContent==='file-fixture.txt'",
			),
		);
		await js(
			"document.getElementById('agentMode').click();document.getElementById('message').value='Прочитай приложенный документ';document.getElementById('compose').requestSubmit()",
		);
		await until(() =>
			js(
				"document.getElementById('history').textContent.includes('Код из файла 4815.')",
			),
		);
		assert.ok(
			await js(
				"document.getElementById('history').textContent.includes('file-fixture.txt') && document.getElementById('attachmentChip').hidden",
			),
		);
		await js("document.querySelector('#dialog .back').click()");
		console.log(
			"Browser navigation, page text, viewport vision, research loop and file attachment verified.",
		);
		const modelCalls = requests.length;
		assert.match(
			(await ask("Создай тхт файл с надписью максимка")).answer.text,
			/Создал файл/u,
		);
		assert.equal(requests.length, modelCalls);
		assert.equal(
			fs.readFileSync(path.join(testDesktop, "Заметка.txt"), "utf8"),
			"максимка",
		);
	} finally {
		dialog.showOpenDialog = originalPicker;
		for (const window of BrowserWindow.getAllWindows())
			if (window.getTitle().includes("Invoke · Браузер")) window.destroy();
		server.closeAllConnections();
		await new Promise((resolve) => server.close(resolve));
	}
}
async function checkWindowActions(ask) {
	const title = `Invoke QA ${process.pid}`;
	const script = `
Add-Type -AssemblyName System.Windows.Forms
Add-Type -Name Fixture -Namespace QA -MemberDefinition '[System.Runtime.InteropServices.DllImport("user32.dll")] public static extern bool ShowWindow(System.IntPtr hwnd,int cmd);'
$form = New-Object Windows.Forms.Form
$form.Text = '${title}'
$form.TopMost = $true
$field = New-Object Windows.Forms.TextBox
$field.AccessibleName = 'Editor'
$field.Add_TextChanged({ [Console]::WriteLine('TYPED:' + $field.Text) })
$button = New-Object Windows.Forms.Button
$button.Text = 'Check'
$button.Top = 40
$button.Add_Click({ [Console]::WriteLine('VALUE:' + $field.Text) })
$form.Controls.AddRange(@($field, $button))
$form.Add_Shown({ [void][QA.Fixture]::ShowWindow($form.Handle,5); $form.Activate(); [void]$field.Focus(); [Console]::WriteLine('READY') })
[void]$form.ShowDialog()
`;
	const child = spawn(
		path.join(
			process.env.SystemRoot,
			"System32/WindowsPowerShell/v1.0/powershell.exe",
		),
		[
			"-NoProfile",
			"-STA",
			"-EncodedCommand",
			Buffer.from(script, "utf16le").toString("base64"),
		],
		{ windowsHide: true, stdio: ["ignore", "pipe", "ignore"] },
	);
	let log = "";
	child.stdout.on("data", (chunk) => {
		log += chunk;
	});
	try {
		await until(() => log.includes("READY"));
		const windows = await ask("Какие окна открыты?");
		assert.ok(
			windows.answer.text.includes(title),
			"Windows must enumerate the test form before operating it",
		);
		assert.match((await ask(`Сверни окно ${title}`)).answer.text, /Свернул/u);
		assert.match(
			(await ask(`Восстанови окно ${title}`)).answer.text,
			/Восстановил/u,
		);
		const inspection = (await ask(`Покажи кнопки в ${title}`)).answer.text;
		assert.ok(
			!inspection.startsWith("Окно не показало") &&
				inspection.includes("Check"),
			inspection,
		);
		assert.match(
			(await ask(`Посмотри окно «${title}»`)).answer.text,
			/Изображение окна прочитано/u,
		);
		try {
			await ask(`Напечатай в «${title}» Test+42!`);
		} catch (error) {
			if (!/Windows не дала переключиться/u.test(error.message)) throw error;
			assert.ok(!log.includes("TYPED:"));
			console.log(
				"Windows denied fixture focus; verified target was not typed into.",
			);
			return;
		}
		await until(() => log.includes("TYPED:Test+42!"));
		await ask(`Нажми «Check» в ${title}`);
		await until(() => log.includes("VALUE:Test+42!"));
		console.log("Win32 typed into the target and invoked its button.");
	} finally {
		child.kill();
	}
}
async function main() {
	const { openStore } = await import(
		pathToFileURL(path.join(root, "dist/main/store.js")).href
	);
	const db = openStore(path.join(app.getPath("userData"), "assistant.sqlite"));
	db.write("settings", { ...db.settings(), wakeEnabled: false });
	db.close();
	await import(pathToFileURL(path.join(root, "dist/main/index.js")).href);
	const win = await until(() => BrowserWindow.getAllWindows()[0]);
	const js = (code) => win.webContents.executeJavaScript(code, true);
	await until(
		async () =>
			await js("Boolean(document.getElementById('options')?.onclick)"),
	);
	await sleep(350);
	assert.equal(app.getName(), "Invoke");
	assert.equal(win.getTitle(), "Invoke");
	const capture = async (file) =>
		fs.writeFileSync(file, (await win.webContents.capturePage()).toPNG());
	assert.ok(
		await js(
			"document.fonts.load('14px Manrope','Макса').then(faces=>faces.some(face=>face.status==='loaded'))",
		),
	);
	assert.ok(
		await js(
			"document.fonts.load('11px IBM Plex Mono','Макса').then(faces=>faces.some(face=>face.status==='loaded'))",
		),
	);
	assert.ok(
		await js(
			"document.querySelector('.ambient').getBoundingClientRect().height>innerHeight-4",
		),
	);
	const footerAligned = () =>
		js(`(() => {
		const bounds = selector => document.querySelector(selector).getBoundingClientRect();
		const aligned = (a, b) => Math.abs(a - b) < 0.75;
		const actions = bounds('.actions');
		const shortcut = bounds('#shortcut');
		return aligned(actions.left, bounds('#status').left)
			&& aligned(actions.left, bounds('.mark').left)
			&& aligned(bounds('.indicator').left, bounds('.mic-dot').left)
			&& (!shortcut.width || aligned(shortcut.right, actions.right));
	})()`);
	assert.ok(await footerAligned());
	const widgetSize = win.getContentSize();
	try {
		win.setContentSize(320, 416);
		await until(() => js("matchMedia('(max-width: 340px)').matches"));
		assert.ok(await footerAligned());
	} finally {
		win.setContentSize(...widgetSize);
	}
	await until(() => js("!matchMedia('(max-width: 340px)').matches"));
	await capture(path.join(docs, "widget.png"));
	const pointer = await js(`(() => {
		const rect = document.getElementById('chat').getBoundingClientRect();
		return {x:Math.round(rect.left+rect.width/2),y:Math.round(rect.top+rect.height/2)};
	})()`);
	win.webContents.sendInputEvent({ type: "mouseMove", ...pointer });
	await until(() => js("document.body.dataset.pointer==='on'"));
	assert.ok(
		await js(
			"document.getElementById('gridSignal').style.transform.startsWith('translate')",
		),
	);
	await js(
		`document.getElementById('home').dispatchEvent(new PointerEvent('pointerdown',{bubbles:true,clientX:innerWidth/2,clientY:innerHeight*.424,button:0,buttons:1}));`,
	);
	assert.ok(
		await js(
			"document.body.dataset.orbDrag==='on' && document.getElementById('gridPulse').getAnimations().length===1 && getComputedStyle(document.querySelector('.reflections')).pointerEvents==='none'",
		),
	);
	await js("window.dispatchEvent(new PointerEvent('pointerup'))");
	assert.ok(
		await js(
			"!document.body.dataset.orbDrag && document.querySelectorAll('.scene p').length===0",
		),
	);
	await sleep(95);
	await capture(path.join(docs, "widget-hover.png"));
	for (let i = 0; i < 24; i++) {
		await capture(path.join(out, `frame-${String(i).padStart(3, "0")}.png`));
		await sleep(70);
	}
	await js("document.getElementById('options').click()");
	await until(() => js("!document.getElementById('settings').hidden"));
	assert.ok(
		await js(
			"document.getElementById('llmStatus').textContent.includes('jarvis-model.test')",
		),
	);
	await js(`const connectionFields = document.getElementById('prefs').elements;
		connectionFields.provider.value='groq';
		connectionFields.provider.dispatchEvent(new Event('change'));`);
	assert.equal(
		await js("connectionFields.apiBase.value"),
		"https://api.groq.com/openai/v1",
	);
	assert.equal(await js("connectionFields.model.value"), "qwen/qwen3.8-27b");
	await assert.rejects(
		js(
			"window.desktop.settings({}, {mode:'manual',base:'https://other.example/v1'})",
		),
		/ключ для выбранного/u,
	);
	await js(
		`window.desktop.settings({}, {mode:'manual',base:'https://jarvis-model.test/v1',key:'test-protected'});`,
	);
	const savedConnection = await js("window.desktop.connection()");
	assert.ok(savedConnection.manual && savedConnection.key);
	assert.ok(!JSON.stringify(savedConnection).includes("test-protected"));
	const testDb = openStore(
		path.join(app.getPath("userData"), "assistant.sqlite"),
	);
	assert.ok(testDb.read("protectedApis", {}).llm.sealed);
	assert.ok(
		!JSON.stringify(testDb.read("protectedApis", {})).includes(
			"test-protected",
		),
	);
	testDb.close();
	await js(`window.desktop.settings({}, {mode:'auto'});`);
	await js(`connectionFields.provider.value='auto';
		connectionFields.provider.dispatchEvent(new Event('change'));
		document.getElementById('tab-voice').click();`);
	assert.ok(
		await js(
			"!document.getElementById('prefs-voice').hidden && !connectionFields.wakeAlias",
		),
	);
	await js(`const form=document.getElementById('prefs');form.elements.name.value='Maksa';form.elements.name.dispatchEvent(new Event('input'));form.elements.speak.checked=true;
    window.audioStarts=0;const start=AudioBufferSourceNode.prototype.start;AudioBufferSourceNode.prototype.start=function(...args){window.audioStarts++;return start.apply(this,args)};
    Object.defineProperty(navigator.mediaDevices,'getUserMedia',{value:async()=>{
      const audio=new AudioContext({sampleRate:16000}),osc=audio.createOscillator(),gain=audio.createGain(),out=audio.createMediaStreamDestination();
      osc.connect(gain);gain.connect(out);gain.gain.value=0;osc.start();
      await audio.resume();
      const t=audio.currentTime, attempt=window.recorders=(window.recorders||0)+1;
      const starts=attempt===1?[.25,1.55,2.77]:[.25];
      for(const at of starts){gain.gain.setValueAtTime(.2,t+at);gain.gain.setValueAtTime(0,t+at+.32)}
      setTimeout(()=>audio.close(),5700);return out.stream
    }});`);
	await sleep(220);
	await capture(path.join(docs, "name-settings.png"));
	await js("form.requestSubmit()");
	await until(() =>
		js("document.getElementById('title').textContent==='Maksa'"),
	);
	assert.ok(
		await js("window.desktop.initial().then(s=>s.settings.wakeEnabled)"),
	);
	win.close();
	assert.equal(win.isVisible(), false);
	await until(() => win.isVisible());
	await until(() =>
		js(
			"window.desktop.initial().then(s=>s.history.some(m=>m.text==='Всё нормально. А у тебя как?'))",
		),
	);
	const history = await js("window.desktop.initial().then(s=>s.history)");
	assert.equal(history.length, 2);
	assert.equal(history[0].text, "Привет, кд.чд...");
	assert.equal(history[1].text, "Всё нормально. А у тебя как?");
	assert.deepEqual(requests[0], {
		text: "Привет, кд.чд...",
		tools: undefined,
		max_tokens: 128,
	});
	assert.equal(transcriptions, 3);
	await until(() => js("document.body.dataset.state==='SPEAKING'"));
	assert.ok(
		await js(
			"document.getElementById('status').textContent.includes('нормально') && document.querySelectorAll('.scene p').length===0",
		),
	);
	assert.ok(
		await js(
			"!document.getElementById('caption').hidden && document.getElementById('caption').textContent.length > 0",
		),
	);
	await capture(path.join(docs, "speaking.png"));
	await until(() =>
		js(
			"window.desktop.initial().then(s=>s.history[3]?.text.includes('Привет, кд.чд...'))",
		),
	);
	await until(() =>
		js(
			"window.desktop.initial().then(s=>s.history[5]?.text==='Меня зовут Maksa.')",
		),
	);
	await js("document.getElementById('mute').click()");
	await until(() => js("window.desktop.initial().then(s=>s.settings.muted)"));
	await until(() =>
		js(
			"document.getElementById('mute').getAttribute('aria-pressed')==='false' && document.getElementById('activity').textContent==='Выключен'",
		),
	);
	win.webContents.reload();
	await until(() =>
		js(
			"document.title==='Invoke' && document.getElementById('title').textContent==='Maksa' && Boolean(document.getElementById('chat')?.onclick)",
		),
	);
	await js("document.getElementById('chat').click()");
	const inputHeight = await js(
		"document.getElementById('message').clientHeight",
	);
	assert.ok(await js("document.getElementById('send').disabled"));
	await js(
		"document.getElementById('message').value='строка\\nещё\\nтретья';document.getElementById('message').dispatchEvent(new Event('input'))",
	);
	assert.ok(
		await js(
			`!document.getElementById('send').disabled && document.getElementById('message').clientHeight>${inputHeight}`,
		),
	);
	await js(
		"document.getElementById('message').value='Макса, который час?';document.getElementById('send').click()",
	);
	await until(() =>
		js("window.desktop.initial().then(s=>s.history.length===8)"),
	);
	await js(
		"document.getElementById('message').value='таймер 1 секунда тест';document.getElementById('compose').requestSubmit()",
	);
	await until(() =>
		js("window.desktop.initial().then(s=>s.history.length===10)"),
	);
	await js("document.querySelector('#dialog .back').click()");
	await until(() =>
		js("document.getElementById('reminder').textContent.includes('тест')"),
	);
	const recall = await js(
		"window.desktop.ask(crypto.randomUUID(),'Найди в переписке Maksa')",
	);
	assert.ok(recall.local && recall.answer.text.includes("Меня зовут Maksa."));
	const recent = await js(
		"window.desktop.ask(crypto.randomUUID(),'Прочитай последние 5 сообщений')",
	);
	assert.ok(recent.local && recent.answer.text.includes("Ты ·"));
	const ask = (value) =>
		js(`window.desktop.ask(crypto.randomUUID(),${JSON.stringify(value)})`);
	await checkReaderAndBrowser(ask, js);
	const before = requests.length;
	const playResult = await ask("Открой любое видео на YouTube");
	assert.equal(requests.length, before);
	assert.match(
		external.at(-1),
		/^https:\/\/www\.youtube\.com\/watch\?v=[\w-]{11}$/u,
	);
	assert.match(playResult.answer.text, /ссылку на ролик/u);
	const home = win.getBounds(),
		area = screen.getDisplayMatching(home).workArea;
	if (area.width - home.width > 64) {
		const moves = new Set();
		const monitor = setInterval(
			() => moves.add(win.getPosition().join(",")),
			20,
		);
		await ask("Переместись в левый верхний угол");
		clearInterval(monitor);
		const moved = win.getBounds();
		assert.ok(
			moved.x >= area.x && moved.x + moved.width <= area.x + area.width,
		);
		assert.ok(
			moved.y >= area.y && moved.y + moved.height <= area.y + area.height,
		);
		if (Math.hypot(moved.x - home.x, moved.y - home.y) > 40)
			assert.ok(moves.size > 3);
		await ask("Вернись обратно");
		assert.deepEqual(win.getBounds(), home);
	}
	await js("document.getElementById('chat').click()");
	await sleep(250);
	const frost = () =>
		js(`(() => {
		const style = getComputedStyle(document.querySelector('.scene-frost'));
		return [style.opacity, style.backgroundColor, style.backdropFilter];
	})()`);
	const dialogFrost = await frost();
	assert.equal(dialogFrost[0], "1");
	await capture(path.join(docs, "dialog.png"));
	await js("document.querySelector('#dialog .back').click()");
	offline = true;
	await assert.rejects(ask("Как дела?"), /нет соединения/u);
	offline = false;
	assert.equal(
		(await ask("Как дела?")).answer.text,
		"Всё нормально. А у тебя как?",
	);
	const previousTurn = ask("Проверь отмену");
	const cancelled = assert.rejects(previousTurn, /abort/i);
	await until(() => requests.some((item) => item.text === "Проверь отмену"));
	const nextTurn = await ask("Как дела?");
	await cancelled;
	assert.equal(nextTurn.answer.text, "Всё нормально. А у тебя как?");
	await js(`{
		const clear = CanvasRenderingContext2D.prototype.clearRect;
		window.draws = 0;
		CanvasRenderingContext2D.prototype.clearRect = function(...args) { window.draws++; return clear.apply(this,args); };
		document.getElementById('chat').click();
		document.getElementById('message').value='Проверь переключение';
		document.getElementById('compose').requestSubmit();
	}`);
	await until(() =>
		requests.some((item) => item.text === "Проверь переключение"),
	);
	await js("document.getElementById('options').click()");
	await sleep(250);
	assert.deepEqual(await frost(), dialogFrost);
	assert.ok(
		await js(`(() => {
		const style = getComputedStyle(document.querySelector('.scene-frost'));
		return style.opacity==='1' && style.backdropFilter.startsWith('blur(') && document.getElementById('sphere').clientWidth>0;
	})()`),
	);
	const draws = await js("window.draws");
	await sleep(300);
	assert.ok(
		(await js("window.draws")) > draws,
		"Orb stopped behind the settings",
	);
	await capture(path.join(docs, "settings-frost.png"));
	await until(() =>
		js(
			"window.desktop.initial().then(s=>s.history.some(m=>m.text==='Проверь переключение'))",
		),
	);
	await js(
		"document.querySelector('#settings .back').click();document.getElementById('chat').click()",
	);
	voiceDown = true;
	await js(
		"document.getElementById('message').value='Проверка отсутствия озвучки';document.getElementById('compose').requestSubmit()",
	);
	await until(() =>
		js(
			"document.getElementById('dialogStatus').textContent.includes('Озвучка недоступна')",
		),
	);
	assert.ok(
		await js(
			"document.getElementById('history').textContent.includes('Этот ответ остаётся на экране.')",
		),
	);
	voiceDown = false;
	const workingSet = () =>
		Math.round(
			app.getAppMetrics().reduce((n, p) => n + p.memory.workingSetSize, 0) /
				1024,
		);
	const beforeBurst = workingSet();
	for (let i = 0; i < 96; i++) await ask("Как дела?");
	console.log(
		"RSS MiB before/after 96 sequential turns",
		beforeBurst,
		workingSet(),
	);
	await js(
		"document.getElementById('options').click();document.querySelector('#settings .back').click()",
	);
	win.webContents.forcefullyCrashRenderer();
	await until(() =>
		js("Boolean(document.getElementById('chat')?.onclick)").catch(() => false),
	);
	await js("document.getElementById('chat').click()");
	assert.equal(
		await js("document.querySelectorAll('#history article').length"),
		80,
	);
	await js("document.getElementById('older').click()");
	await until(() => js("!document.getElementById('latest').hidden"));
	assert.ok(
		await js("document.querySelectorAll('#history article').length <= 50"),
	);
	if (process.platform === "win32") {
		const result = await js(
			"window.desktop.ask(crypto.randomUUID(),'Какие окна открыты?')",
		);
		assert.ok(result.local && result.answer.text.length > 0);
		try {
			const volume = await ask("Громкость");
			assert.match(volume.answer.text, /Громкость \d+%/u);
			console.log("Win32 default audio endpoint verified.");
		} catch (error) {
			if (!/состояние звука Windows/u.test(error.message)) throw error;
			console.log(
				"Win32 default audio endpoint unavailable for this Windows session.",
			);
		}
		win.hide();
		try {
			await checkWindowActions(ask);
		} finally {
			win.show();
		}
	}
	await js(
		"document.getElementById('clear').click();document.querySelector('#confirm [value=allow]').click()",
	);
	await until(() => js("window.desktop.initial().then(s=>!s.history.length)"));
	await js("document.querySelector('#dialog .back').click()");
	await until(() =>
		js("document.getElementById('status').textContent==='Готов к работе.'"),
	);
	const metrics = app.getAppMetrics();
	console.log(
		"PASS Electron: Invoke identity, protected API settings, composer growth, frosted settings, wake from tray, speech during recognition, conversation recall, persistence and timer.",
	);
	console.log(
		"RSS MiB",
		Math.round(metrics.reduce((n, p) => n + p.memory.workingSetSize, 0) / 1024),
	);
	console.log(
		"CPU % sample",
		metrics.reduce((n, p) => n + p.cpu.percentCPUUsage, 0).toFixed(2),
	);
}
main().then(
	() => app.exit(0),
	(error) => {
		console.error(error);
		app.exit(1);
	},
);
