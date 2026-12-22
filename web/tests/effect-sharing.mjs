import assert from "node:assert/strict";
import { fileURLToPath } from "node:url";
import { build } from "esbuild";
import { chromium } from "playwright-core";

const web = new URL("../", import.meta.url);
const bundle = await build({
  stdin: { resolveDir: fileURLToPath(web), contents: `
    import { ParticleLibrary, systems } from "./src/effects/particles/index";
    import { ArrivalModels } from "./src/effects/special/pantheon-arrival";
    window.check = async () => {
      const library = new ParticleLibrary();
      const arrival = new ArrivalModels();
      arrival.prepare();
      const names = Object.keys(systems).filter(name =>
        /^(baron|jayce|ziggs)\\//.test(name) ||
        ["mega_inferno_bomb/missile", "aurelionsol/idle_body_beam",
         "pantheon/tap", "pantheon/tap_empowered", "pantheon/enraged"].includes(name));
      const tracks = Object.fromEntries(await Promise.all(names.map(async name =>
        [name, await library.load(name)])));
      while (arrival.loading) await new Promise(resolve => setTimeout(resolve, 10));
      if (!arrival.data) throw Error("Pantheon arrival failed");
      const bomb = tracks["mega_inferno_bomb/missile"];
      const basic = tracks["ziggs/missile"];
      const i = bomb.layers.findIndex(l => l.meshPivot);
      const j = basic.layers.findIndex(l => l.meshFile === bomb.layers[i].meshFile);
      const offset = bomb.layers[i].meshPivot;
      const base = basic.shapes[j].attributes.position;
      const shifted = bomb.shapes[i].attributes.position;
      for (let n = 0; n < base.count; n++) {
        if (shifted.getX(n) !== Math.fround(base.getX(n) + offset[0]) ||
            shifted.getY(n) !== Math.fround(base.getY(n) - offset[1]) ||
            shifted.getZ(n) !== Math.fround(base.getZ(n) - offset[2])) throw Error("Bomb pivot changed");
      }
      if (!tracks["baron/siege_hit"].layers.some(l => l.name === "handglow"))
        throw Error("Missing impact flash");
      library.dispose();
      return names.length;
    }` },
  bundle: true, write: false,
});
const browser = await chromium.launch({ channel: "chrome" });
try {
  const page = await browser.newPage();
  const reads = new Map();
  await page.route("http://effects.test/**", route => {
    const path = new URL(route.request().url()).pathname;
    if (path === "/") return route.fulfill({ contentType: "text/html", body: "<main></main>" });
    assert.ok(path.startsWith("/play/media/"));
    reads.set(path, (reads.get(path) ?? 0) + 1);
    return route.fulfill({ path: fileURLToPath(new URL("public/" + path.slice(6), web)) });
  });
  await page.goto("http://effects.test/");
  await page.addScriptTag({ content: bundle.outputFiles[0].text });
  const systems = await page.evaluate(() => window.check());
  assert.deepEqual([...reads].filter(([, count]) => count !== 1), []);
  console.log(systems, "systems,", reads.size, "distinct files, each requested once");
} finally {
  await browser.close();
}
