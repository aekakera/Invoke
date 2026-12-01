const { app, BrowserWindow } = require("electron");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const root = path.resolve(__dirname, "..");
const out = path.join(root, ".local", "qa"),
	docs = path.join(out, "screens");
fs.mkdirSync(out, { recursive: true });
fs.mkdirSync(docs, { recursive: true });
app.setPath("userData", fs.mkdtempSync(path.join(out, "profile-")));
app.setAppPath(root);
process.env.FISH_API_KEY = "test-fixture";
app.commandLine.appendSwitch("autoplay-policy", "no-user-gesture-required");
const phrases = [
	"Hey Jarvis, what is your name?",
	"Эй, Нова!",
	"Как тебя зовут?",
];
let transcriptions = 0;
global.fetch = async (url, request) => {
	if (url === "https://api.fish.audio/v1/tts")
		return new Response(fs.readFileSync(path.join(root, "ui/ready.mp3")));
	assert.equal(url, "https://api.fish.audio/v1/asr");
	assert.ok(request.body.get("audio").size > 1000);
	return Response.json({ text: phrases[transcriptions++] || "" });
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
async function main() {
	await import("../dist/main/index.js");
	const win = await until(() => BrowserWindow.getAllWindows()[0]);
	const js = (code) => win.webContents.executeJavaScript(code, true);
	await until(
		async () =>
			await js("Boolean(document.getElementById('options')?.onclick)"),
	);
	await sleep(350);
	const capture = async (file) =>
		fs.writeFileSync(file, (await win.webContents.capturePage()).toPNG());
	await capture(path.join(docs, "widget.png"));
	for (let i = 0; i < 24; i++) {
		await capture(path.join(out, `frame-${String(i).padStart(3, "0")}.png`));
		await sleep(70);
	}
	await js("document.getElementById('options').click()");
	await until(() => js("!document.getElementById('settings').hidden"));
	await js(`const form=document.getElementById('prefs');form.elements.name.value='Нова';form.elements.speak.checked=true;
    window.audioStarts=0;const start=AudioBufferSourceNode.prototype.start;AudioBufferSourceNode.prototype.start=function(...args){window.audioStarts++;return start.apply(this,args)};
    form.elements.wakeEnabled.checked=true;
    Object.defineProperty(navigator.mediaDevices,'getUserMedia',{value:async()=>{
      const audio=new AudioContext({sampleRate:16000}),osc=audio.createOscillator(),gain=audio.createGain(),out=audio.createMediaStreamDestination();
      osc.connect(gain);gain.connect(out);gain.gain.value=0;osc.start();
      await audio.resume();const t=audio.currentTime;gain.gain.setValueAtTime(.2,t+.25);gain.gain.setValueAtTime(0,t+.65);
      setTimeout(()=>audio.close(),3500);return out.stream
    }});`);
	await sleep(220);
	await capture(path.join(docs, "name-settings.png"));
	await js("form.requestSubmit()");
	await until(() => js("document.title==='Нова'"));
	await until(() =>
		js(
			"document.getElementById('status').textContent.includes('Меня зовут Нова')",
		),
	);
	const history = await js("window.desktop.initial().then(s=>s.history)");
	assert.equal(history.length, 2);
	assert.equal(history[0].text, "Как тебя зовут?");
	assert.equal(history[1].text, "Меня зовут Нова.");
	assert.equal(transcriptions, 3);
	await until(() => js("window.audioStarts>=2"));
	await js("document.getElementById('mute').click()");
	await until(() => js("window.desktop.initial().then(s=>s.settings.muted)"));
	win.webContents.reload();
	await until(() =>
		js(
			"document.title==='Нова' && Boolean(document.getElementById('chat')?.onclick)",
		),
	);
	await js(
		"document.getElementById('chat').click();document.getElementById('message').value='Нова, который час?';document.getElementById('compose').requestSubmit()",
	);
	await until(() =>
		js("window.desktop.initial().then(s=>s.history.length===4)"),
	);
	await js(
		"document.getElementById('message').value='таймер 1 секунда тест';document.getElementById('compose').requestSubmit()",
	);
	await until(() =>
		js("window.desktop.initial().then(s=>s.history.length===6)"),
	);
	await js("document.querySelector('#dialog .back').click()");
	await until(() =>
		js("document.getElementById('status').textContent==='тест'"),
	);
	const metrics = app.getAppMetrics();
	console.log(
		"PASS real Electron renderer, renamed wake word, ignored old name, follow-up, persisted settings, text command and timer.",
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
