const { contextBridge, ipcRenderer } = require("electron");
const api = {};
for (const name of [
	"initial",
	"voiceAvailable",
	"readyAudio",
	"settings",
	"connection",
	"localFolder",
	"hide",
	"reveal",
	"config",
	"connect",
	"clear",
	"cancel",
	"asr",
	"tts",
	"ask",
	"attachFile",
	"detachFile",
	"forget",
	"older",
	"diagnostics",
	"reduceMotion",
]) {
	api[name] = (...args) => ipcRenderer.invoke(name, ...args);
}
api.onShortcut = (fn) => ipcRenderer.on("shortcut", () => fn());
api.onVisibility = (fn) =>
	ipcRenderer.on("visibility", (_, visible) => fn(visible));
api.onDelta = (fn) => ipcRenderer.on("delta", (_, id, text) => fn(id, text));
api.onTool = (fn) => ipcRenderer.on("tool", (_, id, step) => fn(id, step));
api.onRoute = (fn) =>
	ipcRenderer.on("route", (_, id, route, early) => fn(id, route, early));
api.onReminder = (fn) => ipcRenderer.on("reminder", (_, text) => fn(text));
contextBridge.exposeInMainWorld("desktop", api);
