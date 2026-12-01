const { contextBridge, ipcRenderer } = require("electron");
const api = {};
for (const name of [
	"initial",
	"voiceAvailable",
	"readyAudio",
	"settings",
	"hide",
	"config",
	"connect",
	"clear",
	"cancel",
	"asr",
	"tts",
	"ask",
	"forget",
]) {
	api[name] = (...args) => ipcRenderer.invoke(name, ...args);
}
api.onShortcut = (fn) => ipcRenderer.on("shortcut", () => fn());
api.onDelta = (fn) => ipcRenderer.on("delta", (_, id, text) => fn(id, text));
api.onTool = (fn) => ipcRenderer.on("tool", (_, id, action) => fn(id, action));
api.onReminder = (fn) => ipcRenderer.on("reminder", (_, text) => fn(text));
contextBridge.exposeInMainWorld("desktop", api);
