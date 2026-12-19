// Run from web with npm run fit:shields. Without --write, print measurements only.
import { build } from "esbuild";
import { chromium } from "playwright-core";
import { fileURLToPath } from "node:url";
import { writeFile } from "node:fs/promises";
import assert from "node:assert/strict";
import shieldBases from "./shield-bases.json" with { type: "json" };

const web = new URL("../", import.meta.url);
const bundle = await build({
  bundle: true,
  write: false,
  stdin: {
    resolveDir: fileURLToPath(web),
    contents: 'import {measure} from "./tools/shield-silhouette.js";window.measure=measure;',
  },
});
const browser = await chromium.launch({ channel: "chrome" });
try {
  const page = await browser.newPage();
  const errors = [];
  page.on("pageerror", (e) => errors.push(e.message));
  page.on("console", (m) => {
    if (/THREE.WebGLProgram|GL_INVALID/.test(m.text())) errors.push(m.text());
  });
  await page.route("http://fit.test/**", (route) => {
    const path = new URL(route.request().url()).pathname;
    if (path === "/")
      return route.fulfill({ contentType: "text/html", body: '<script src="/test.js"></script>' });
    if (path === "/test.js")
      return route.fulfill({ contentType: "text/javascript", body: bundle.outputFiles[0].text });
    if (path.startsWith("/play/media/"))
      return route.fulfill({ path: fileURLToPath(new URL("public/" + path.slice(6), web)) });
    return route.abort();
  });
  await page.goto("http://fit.test/");
  const rows = await page.evaluate(() => window.measure());
  assert.deepEqual(errors, []);
  const table = {};
  for (const { asset, joint, radius, coverage, fill } of rows.sort((a, b) =>
    a.asset.localeCompare(b.asset, "en"),
  )) {
    assert.ok(radius > 0 && coverage > 0 && fill > 0, asset);
    table[asset] = { joint, radius };
  }
  for (const asset of Object.keys(shieldBases)) assert.ok(table[asset], "Unused shield base " + asset);
  if (process.argv.includes("--write"))
    await writeFile(new URL("src/model-shields.json", web), JSON.stringify(table, null, 2) + "\n");
  console.log(JSON.stringify(rows, null, 2));
} finally {
  await browser.close();
}
