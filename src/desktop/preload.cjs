// Bridge between the sandboxed editor page and the main process.
const { contextBridge, ipcRenderer } = require("electron");

const channels = [
  "state",
  "reveal",
  "set-type",
  "undo",
  "redo",
  "emphasis",
  "toggle-dual",
  "toggle-sidebar",
  "find",
  "live",
  "toast",
  "select-all",
  "title-page",
  "next-change",
  "review-current",
  "insert-note",
  "update",
  "drafts",
  "save-draft",
  "show-drafts",
  "ask",
  "ask-ai",
  "ai",
  "ai-setup",
];

contextBridge.exposeInMainWorld("sw", {
  state: () => ipcRenderer.invoke("state"),
  formats: () => ipcRenderer.invoke("formats"),
  live: () => ipcRenderer.invoke("live"),
  op: (op) => ipcRenderer.invoke("op", op),
  undo: () => ipcRenderer.invoke("undo"),
  redo: () => ipcRenderer.invoke("redo"),
  title: (entries) => ipcRenderer.invoke("title", entries),
  complete: (q) => ipcRenderer.invoke("complete", q),
  command: (name) => ipcRenderer.invoke("command", name),
  context: (ctx) => ipcRenderer.send("context", ctx),
  review: (action) => ipcRenderer.invoke("review", action),
  drafts: (action) => ipcRenderer.invoke("drafts", action),
  ask: (req) => ipcRenderer.invoke("ask", req),
  askStop: () => ipcRenderer.invoke("ask-stop"),
  ai: (action) => ipcRenderer.invoke("ai", action),
  on: (channel, cb) => {
    if (!channels.includes(channel)) throw new Error(`Unknown channel ${channel}`);
    ipcRenderer.on(channel, (_e, payload) => cb(payload));
  },
});

// Only answered when the app runs with SCRIPTWRIGHT_TEST=1.
contextBridge.exposeInMainWorld("swTest", {
  menu: (id) => ipcRenderer.invoke("test:menu", id),
  answer: (a) => ipcRenderer.invoke("test:answer", a),
  info: () => ipcRenderer.invoke("test:info"),
  flush: () => ipcRenderer.invoke("test:flush"),
  clear: () => ipcRenderer.invoke("test:clear"),
});
