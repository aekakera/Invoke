// Opt-in check. Only the synthesized English sample is sent to ASR.
const { app, BrowserWindow } = require("electron");
const path = require("node:path");
const fs = require("node:fs");
const root = path.resolve(__dirname, ".."),
	qa = path.join(root, ".local", "qa");
fs.mkdirSync(qa, { recursive: true });
app.setPath("userData", fs.mkdtempSync(path.join(qa, "hardware-")));
app.setAppPath(root);
app.commandLine.appendSwitch("autoplay-policy", "no-user-gesture-required");
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
async function main() {
	const { openStore } = await import("../dist/main/store.js");
	const db = openStore(path.join(app.getPath("userData"), "assistant.sqlite"));
	db.write("settings", { ...db.settings(), wakeEnabled: false });
	db.close();
	await import("../dist/main/index.js");
	let win;
	for (let i = 0; i < 100; i++) {
		win = BrowserWindow.getAllWindows()[0];
		if (
			win &&
			!win.webContents.isLoading() &&
			win.webContents.getURL().endsWith("index.html")
		)
			break;
		await sleep(100);
	}
	const js = (code) => win.webContents.executeJavaScript(code, true);
	console.log(
		"Microphone",
		await js(`(async()=>{
    try {const stream=await navigator.mediaDevices.getUserMedia({audio:true});const active=stream.getAudioTracks()[0].readyState;
    await new Promise(r=>setTimeout(r,200));stream.getTracks().forEach(t=>t.stop());return active}
    catch(e){return e.name}
  })()`),
	);
	const playback = await js(`(async()=>{
    const bytes=await window.desktop.tts(crypto.randomUUID(),'Hey Nova, what time is it?')
    const {play}=await import('./audio.js');let peak=0, timer
    await play(bytes.slice(0),'',new AbortController().signal,meter=>{
      if(!meter){clearInterval(timer);return}
      const bins=new Uint8Array(meter.frequencyBinCount)
      timer=setInterval(()=>{meter.getByteFrequencyData(bins);peak=Math.max(peak,...bins)},20)
    })
    return {peak,bytes:Array.from(new Uint8Array(bytes))}
  })()`);
	const { config } = await import("../dist/main/providers.js");
	const form = new FormData();
	form.append(
		"audio",
		new Blob([Uint8Array.from(playback.bytes)], { type: "audio/mpeg" }),
		"synthetic.mp3",
	);
	const res = await fetch("https://api.fish.audio/v1/asr", {
		method: "POST",
		headers: {
			Authorization: `Bearer ${config(root, root).fish}`,
			model: "transcribe-1-pro",
		},
		redirect: "error",
		body: form,
		signal: AbortSignal.timeout(30000),
	});
	const correct = res.ok && /nova/i.test((await res.json()).text);
	console.log(
		"English ASR recognized Nova",
		correct,
		"playback FFT peak",
		playback.peak,
	);
	if (!correct || !playback.peak) throw Error("Voice round trip failed");
	app.getAppMetrics();
	const fps = await js(
		`new Promise(resolve=>{let frames=0;const start=performance.now();function sample(now){frames++;if(now-start>=2000)resolve(Math.round(1000*frames/(now-start)));else requestAnimationFrame(sample)}requestAnimationFrame(sample)})`,
	);
	const metrics = app.getAppMetrics();
	console.log(
		"Window FPS",
		fps,
		"CPU percent",
		metrics.reduce((n, p) => n + p.cpu.percentCPUUsage, 0).toFixed(2),
		"RSS MiB",
		Math.round(metrics.reduce((n, p) => n + p.memory.workingSetSize, 0) / 1024),
		"GPU rasterization",
		app.getGPUFeatureStatus().rasterization,
	);
}
main().then(
	() => app.exit(0),
	(error) => {
		console.error(error.message);
		app.exit(1);
	},
);
