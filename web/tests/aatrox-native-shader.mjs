// Compile the 16.19 mesh programs and compare real WebGL pixels against the Skin0 palette.
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { gunzipSync } from "node:zlib";
import { chromium } from "playwright-core";

const [translator, cache] = process.argv.slice(2);
if (!translator || !cache)
  throw Error(
    "Expected the hexshade translate executable and ShaderCache.dx11.wad.client",
  );
const media = new URL("../public/media/vfx/", import.meta.url);
const index = JSON.parse(
  readFileSync(new URL("../src/battle-effect-assets.json", import.meta.url)),
);
const bytes = gunzipSync(
  readFileSync(new URL(index.systems["aatrox/aa_trail_01"].file, media)),
);
const layers = JSON.parse(
  bytes.subarray(12, 12 + bytes.readUint32LE(8)),
).layers;
const browser = await chromium.launch({ channel: "chrome" });
const folder = mkdtempSync(join(tmpdir(), "clash-native-shader-"));
try {
  const page = await browser.newPage();
  for (const layer of layers.filter((l) => l.paletteFile)) {
    const paths = "ASSETS/Shaders/HLSL/ParticleSystem/";
    execFileSync(translator, [
      cache,
      paths + "MESH_VS.vs," + paths + "MESH_PS.ps",
      folder,
      "ALPHA_TEST=1",
      "PALETTIZE_TEXTURES=1",
      "USE_VERTEX_COLORS=1",
      ...(layer.erosion ? ["ALPHA_EROSION=1"] : []),
    ]);
    const pixel = await page.evaluate(
      async ({ sources, palette, layer }) => {
        const canvas = document.createElement("canvas");
        canvas.width = canvas.height = 4;
        const gl = canvas.getContext("webgl2", {
          antialias: false,
          premultipliedAlpha: false,
        });
        const program = gl.createProgram();
        for (const [i, source] of sources.entries()) {
          const shader = gl.createShader(
            i ? gl.FRAGMENT_SHADER : gl.VERTEX_SHADER,
          );
          gl.shaderSource(shader, source);
          gl.compileShader(shader);
          if (!gl.getShaderParameter(shader, gl.COMPILE_STATUS))
            throw Error(gl.getShaderInfoLog(shader));
          gl.attachShader(program, shader);
        }
        gl.linkProgram(program);
        if (!gl.getProgramParameter(program, gl.LINK_STATUS))
          throw Error(gl.getProgramInfoLog(program));
        gl.useProgram(program);
        const image = new Image();
        image.src = palette;
        await image.decode();
        const identity = [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1];
        // Bind by the translated program's reflected block names. An unobscured scene
        // has full visibility and the color-remap texture has zero alpha.
        const blocks = {
          CharacterPerDrawVertexCB_vs: [[0, identity]],
          PerFrameVertexCB_vs: [
            [0, identity],
            [16, [0, 0, 4, 1]],
          ],
          Globals_vs: [
            [0, [0, 0, 0, 1]],
            [4, [1, 0, 0, 0, 0, 1, 0, 0]],
            [28, [1, 1, 1, 1]],
          ],
          PerFramePixelCB_ps: [[51, [1]]],
          Globals_ps: [
            [0, [layer.palette.row, 0, 0, 0]],
            [4, layer.palette.mix],
          ],
        };
        const globals = blocks.Globals_ps;
        if (layer.erosion)
          globals.push(
            [8, [0, 1.7, 5, 5]],
            [12, [1, 0, 0, 0]],
            [16, [layer.alphaRef]],
          );
        else globals.push([8, [layer.alphaRef]]);
        for (const [name, entries] of Object.entries(blocks)) {
          const slot = gl.getUniformBlockIndex(program, name);
          const data = new Float32Array(
            gl.getActiveUniformBlockParameter(
              program,
              slot,
              gl.UNIFORM_BLOCK_DATA_SIZE,
            ) / 4,
          );
          for (const [offset, value] of entries) data.set(value, offset);
          const buffer = gl.createBuffer();
          gl.bindBuffer(gl.UNIFORM_BUFFER, buffer);
          gl.bufferData(gl.UNIFORM_BUFFER, data, gl.STATIC_DRAW);
          gl.uniformBlockBinding(program, slot, slot);
          gl.bindBufferBase(gl.UNIFORM_BUFFER, slot, buffer);
        }
        const samplers = {
          TEXTURE_TX: [198, 168, 33, 155],
          sPalettesTexture_TX: image,
          PARTICLE_COLOR_TEXTURE_TX: [255, 255, 255, 255],
          FOW_MAP_SharedTexture: [255, 255, 255, 255],
          PIXEL_COLOR_REMAP_RAMP_SharedTexture: [0, 0, 0, 0],
          sAlphaErosionTexture_TX: [255, 0, 0, 255],
        };
        for (const [unit, [name, source]] of Object.entries(
          samplers,
        ).entries()) {
          gl.activeTexture(gl.TEXTURE0 + unit);
          gl.bindTexture(gl.TEXTURE_2D, gl.createTexture());
          gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR);
          gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
          if (Array.isArray(source))
            gl.texImage2D(
              gl.TEXTURE_2D,
              0,
              gl.RGBA,
              1,
              1,
              0,
              gl.RGBA,
              gl.UNSIGNED_BYTE,
              new Uint8Array(source),
            );
          else
            gl.texImage2D(
              gl.TEXTURE_2D,
              0,
              gl.RGBA,
              gl.RGBA,
              gl.UNSIGNED_BYTE,
              source,
            );
          gl.uniform1i(gl.getUniformLocation(program, name), unit);
        }
        gl.bindBuffer(gl.ARRAY_BUFFER, gl.createBuffer());
        gl.bufferData(
          gl.ARRAY_BUFFER,
          new Float32Array([-1, -1, 0.5, 3, -1, 0.5, -1, 3, 0.5]),
          gl.STATIC_DRAW,
        );
        gl.enableVertexAttribArray(0);
        gl.vertexAttribPointer(0, 3, gl.FLOAT, false, 0, 0);
        gl.vertexAttrib3f(1, 0, 0, 1);
        gl.vertexAttrib4f(2, 1, 1, 1, 1);
        gl.vertexAttrib2f(3, 0.5, 0.5);
        gl.drawArrays(gl.TRIANGLES, 0, 3);
        const out = new Uint8Array(4);
        gl.readPixels(2, 2, 1, 1, gl.RGBA, gl.UNSIGNED_BYTE, out);
        if (gl.getError()) throw Error("WebGL2 rejected native shader input");
        return [...out];
      },
      {
        sources: ["vs", "ps"].map((s) =>
          readFileSync(join(folder, s + ".glsl"), "utf8"),
        ),
        palette:
          "data:image/png;base64," +
          readFileSync(new URL(layer.paletteFile, media)).toString("base64"),
        layer,
      },
    );
    const expected = layer.erosion ? [230, 0, 0, 155] : [255, 175, 0, 155];
    assert.ok(
      pixel.every((v, i) => Math.abs(v - expected[i]) <= 2),
      layer.name + " " + pixel,
    );
    console.log(layer.name, pixel);
  }
} finally {
  await browser.close();
  rmSync(folder, { recursive: true, force: true });
}
