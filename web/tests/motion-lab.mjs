// Inspect the final mixer and replay captured workbench snapshots on a fresh rig.
export async function openMotionLab(page) {
  const base = process.env.LOBBY_URL ?? "http://127.0.0.1:4317";
  const errors = [];
  page.on("pageerror", e => errors.push(e.message));
  page.on("console", m => {
    if (/THREE.PropertyBinding|WebGLProgram: Shader Error|Battle model unavailable/.test(m.text())) errors.push(m.text());
  });
  await page.addInitScript(() => {
    const scenes = [];
    window.__THREE_DEVTOOLS__ = new EventTarget();
    window.__THREE_DEVTOOLS__.addEventListener("observe", ({ detail }) => {
      if (detail.isScene) scenes.push(detail);
    });
    window.scenes = scenes;
    window.rig = id => scenes.map(s => s.getObjectById(id)).find(Boolean);
    document.addEventListener("battle-render", e => window.paint = e.detail, true);
    const Socket = WebSocket;
    window.WebSocket = class extends Socket {
      constructor(...args) {
        super(...args);
        if (!String(args[0]).endsWith("/workbench/live")) return;
        // Feed a previously received lab snapshot back to the page only.
        window.replaySnapshot = frame => this.dispatchEvent(
          new MessageEvent("message", { data: JSON.stringify(frame) }));
        let pending;
        window.edit = cmd => new Promise((resolve, reject) => {
          pending = { resolve, reject };
          this.send(JSON.stringify(cmd));
        });
        this.addEventListener("message", e => {
          const f = JSON.parse(e.data);
          if (f.type === "error") pending?.reject(Error(f.message));
          if (f.type !== "frame") return;
          window.frame = f;
          pending?.resolve();
          pending = undefined;
        });
      }
    };
  });
  await page.goto(base + "/play/workbench?animationTrace");
  await page.getByRole("button", { name: "暂停战斗" }).click();
  await page.waitForFunction(() => window.frame?.lab.paused);
  return errors;
}
