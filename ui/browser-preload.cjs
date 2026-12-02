const { contextBridge, ipcRenderer } = require("electron");
const channel = "assistant:browser";
contextBridge.exposeInMainWorld("assistantBrowser", {
	control: (command, value) => ipcRenderer.invoke(channel, command, value),
	onState: (update) =>
		ipcRenderer.on(`${channel}:state`, (_, value) => update(value)),
});
