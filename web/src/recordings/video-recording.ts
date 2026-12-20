import { createCaptureOverlay } from "./capture-overlay";
import { terrainFor } from "../battle/map";
import { useEffect, useRef, useState } from "react";
import type { CaptureFrame } from "../field/battle-field";
import { fieldMargin } from "../battle/projection";
import { getMixer } from "../platform/mixer";
import type { Catalog, Match } from "../platform/api";
import { cardArt } from "../cards/card-art";
import { preferences, type RecordingOptions } from "../platform/preferences";
import { downloadClip, saveClip } from "./video-library";

export function videoSupported() {
  return (
    typeof MediaRecorder !== "undefined" &&
    typeof HTMLCanvasElement.prototype.captureStream === "function"
  );
}

function startVideo(
  match: Match,
  catalog: Catalog,
  opts: RecordingOptions,
  finished: (message: string) => void,
) {
  if (!videoSupported())
    throw new Error("此浏览器不支持视频录制，可以使用对局回放");
  const canvas = document.createElement("canvas");
  const short = opts.resolution,
    long = Math.round((short * 16) / 9 / 2) * 2;
  const w = (canvas.width = opts.aspect === "16:9" ? long : short);
  const h = (canvas.height = opts.aspect === "9:16" ? long : short);
  const ctx = canvas.getContext("2d", { alpha: false })!;
  const images = new Map<string, HTMLImageElement>();
  const cards = new Map(catalog.cards.map((c) => [c.id, c]));
  function image(src: string) {
    let img = images.get(src);
    if (!img) {
      img = new Image();
      img.src = src;
      images.set(src, img);
    }
    return img.complete && img.naturalWidth ? img : undefined;
  }
  for (const id of match.deck.cards) {
    const c = cards.get(id);
    if (c) image(cardArt(c, true));
  }
  const map = catalog.maps.find((m) => m.id === match.map);
  const terrain = terrainFor(map, match.me);
  if (terrain) image(terrain);
  const overlay = createCaptureOverlay(ctx, match, cards, image, opts.hud);
  const stream = canvas.captureStream(opts.fps);
  let audio: MediaStreamAudioDestinationNode | undefined;
  function cleanup() {
    if (audio) getMixer().master.disconnect(audio);
    stream.getTracks().forEach((t) => t.stop());
    images.clear();
  }
  const parts: Blob[] = [];
  const created = Date.now();
  let recorder: MediaRecorder;
  let encodingError = false;
  const startedAt = performance.now();
  let stoppedAt: number | undefined;
  try {
    if (opts.audio) {
      const mixer = getMixer();
      audio = mixer.context.createMediaStreamDestination();
      mixer.master.connect(audio);
      for (const track of audio.stream.getAudioTracks()) stream.addTrack(track);
    }
    const mimeType = [
      "video/webm;codecs=vp8" + (opts.audio ? ",opus" : ""),
      "video/mp4",
      "video/webm",
    ].find((t) => MediaRecorder.isTypeSupported(t));
    recorder = new MediaRecorder(stream, {
      ...(mimeType ? { mimeType } : {}),
      videoBitsPerSecond: Math.round(w * h * opts.fps * 0.15),
    });
    recorder.ondataavailable = (e) => {
      if (e.data.size) parts.push(e.data);
    };
    recorder.onerror = () => {
      encodingError = true;
    };
    recorder.onstop = async () => {
      cleanup();
      if (!parts.length) {
        finished("浏览器未生成视频，请降低画质后重试");
        return;
      }
      const blob = new Blob(parts, {
        type: parts[0].type || recorder.mimeType,
      });
      const clip = {
        id:
          created +
          "-" +
          crypto.getRandomValues(new Uint32Array(1))[0].toString(16),
        title: (map?.name ?? match.map) + " · " + match.opponent,
        created,
        duration: ((stoppedAt ?? performance.now()) - startedAt) / 1000,
        width: w,
        height: h,
        blob,
      };
      try {
        await saveClip(clip);
        finished(
          encodingError
            ? "编码中断，已保存可用片段"
            : "视频已保存到「我的录制」",
        );
      } catch {
        downloadClip(clip);
        finished("本机储存不可用，已导出视频文件");
      }
    };
    recorder.start(1000);
  } catch (e) {
    cleanup();
    throw e;
  }

  // Composite inside the renderer's animation frame, before WebGL clears its drawing buffer.
  let last = -Infinity;
  const paint: CaptureFrame = (frame, gl, hud, cinema, visualTick) => {
    const now = performance.now();
    if (recorder.state !== "recording" || now - last < 1000 / opts.fps - 1)
      return;
    last = now;
    const { map: m } = frame;
    const unit = Math.min(w / 720, h / 1280);
    const tray = opts.hud ? 160 * unit : 0;
    const cy = (h - tray) / 2;
    ctx.fillStyle = m.id === "lowtide-dock" ? "#233136" : "#213a32";
    ctx.fillRect(0, 0, w, h);
    if (cinema) {
      const scale = Math.max(w / gl.width, (h - tray) / gl.height);
      ctx.drawImage(
        gl,
        (w - gl.width * scale) / 2,
        cy - (gl.height * scale) / 2,
        gl.width * scale,
        gl.height * scale,
      );
    } else {
      const sy = Math.min(
        (h - tray) / (m.height + 2 * m.backMargin),
        (w * m.projection) / m.width,
      );
      const sx = sy / m.projection;
      const bg = m.terrain && image(m.terrain);
      if (bg) {
        const bw = m.backdropWidth * sx,
          bh = (bw * bg.naturalHeight) / bg.naturalWidth;
        ctx.drawImage(bg, (w - bw) / 2, cy - bh / 2, bw, bh);
      }
      const bw = (m.width + 2 * fieldMargin) * sx,
        bh = (m.height + 2 * fieldMargin) * sy;
      const hudBox = hud.getBoundingClientRect(), sceneBox = gl.getBoundingClientRect();
      if (gl.width && hudBox.width && hudBox.height) {
        const scaleX = bw / hudBox.width, scaleY = bh / hudBox.height;
        ctx.drawImage(gl, (w - bw) / 2 + (sceneBox.left - hudBox.left) * scaleX,
          cy - bh / 2 + (sceneBox.top - hudBox.top) * scaleY,
          sceneBox.width * scaleX, sceneBox.height * scaleY);
      }
      ctx.drawImage(hud, (w - bw) / 2, cy - bh / 2, bw, bh);
    }
    overlay(frame, visualTick, unit, cy);
  };
  return {
    paint,
    stop() {
      if (recorder.state !== "inactive") {
        stoppedAt = performance.now();
        recorder.stop();
      }
    },
  };
}

export function useVideo(match: Match, catalog: Catalog) {
  const current = useRef<ReturnType<typeof startVideo> | null>(null);
  const [recording, mark] = useState(false),
    [message, notify] = useState("");
  const saving = useRef(false);
  function start() {
    if (current.current || saving.current) return;
    try {
      current.current = startVideo(
        match,
        catalog,
        preferences().recording,
        (text) => {
          saving.current = false;
          current.current = null;
          mark(false);
          notify(text);
        },
      );
      mark(true);
      notify("");
    } catch (e) {
      notify((e as Error).message);
    }
  }
  function stop() {
    if (!current.current || saving.current) return;
    saving.current = true;
    current.current.stop();
    mark(false);
    notify("正在保存视频…");
  }
  useEffect(() => () => current.current?.stop(), []);
  useEffect(() => {
    if (!recording) return;
    function guard(e: BeforeUnloadEvent) {
      e.preventDefault();
      e.returnValue = "";
    }
    window.addEventListener("beforeunload", guard);
    return () => window.removeEventListener("beforeunload", guard);
  }, [recording]);
  const paint: CaptureFrame = (frame, gl, hud, cinema, visualTick) => {
    if (!current.current || saving.current) return;
    try {
      current.current.paint(frame, gl, hud, cinema, visualTick);
    } catch {
      stop();
      notify("视频画面采集已中断，正在保存可用片段");
    }
  };
  return { recording, message, start, stop, paint };
}
