import { useEffect, useRef, useState } from "react";
import { GridHelper, OrthographicCamera, Scene, WebGLRenderer } from "three";
import { OrbitControls } from "three/addons/controls/OrbitControls.js";
import {
  MirrorCast,
  mirrorCharge,
  mirrorHeight,
  mirrorDiameter,
  mirrorTail,
} from "../effects/special/mirror-cast";
import { secondsAt } from "../battle/time";
import { Choice } from "../controls";

const duration = mirrorCharge + mirrorTail;

export function MirrorPreview({ team }: { team: number }) {
  const [enemy, setEnemy] = useState(team !== 0);
  const [enhanced, setEnhanced] = useState(false);
  const [rate, setRate] = useState("1");
  const [playing, play] = useState(true);
  const [age, seek] = useState(0);
  const [error, fail] = useState("");
  const canvas = useRef<HTMLCanvasElement>(null);
  const controls = useRef<OrbitControls<OrthographicCamera>>(null);
  const time = useRef(0);
  const options = useRef({ enemy, enhanced, rate, playing });
  options.current = { enemy, enhanced, rate, playing };

  function jump(value: number) {
    play(false);
    time.current = Math.max(0, Math.min(duration, value));
    seek(time.current);
  }

  useEffect(() => {
    const surface = canvas.current!;
    let renderer: WebGLRenderer;
    try {
      renderer = new WebGLRenderer({ canvas: surface, antialias: true });
    } catch (e) {
      fail(String(e));
      return;
    }
    renderer.setPixelRatio(Math.min(devicePixelRatio, 2));
    renderer.setClearColor(0x12202c);
    const scene = new Scene();
    const camera = new OrthographicCamera(-180, 180, 180, -180, 1, 8000);
    const tilt = (54 * Math.PI) / 180;
    camera.position.set(
      0,
      mirrorHeight * 0.68 + Math.sin(tilt) * 2000,
      Math.cos(tilt) * 2000,
    );
    const orbit = (controls.current = new OrbitControls(camera, surface));
    orbit.target.set(0, mirrorHeight * 0.68, 0);
    orbit.minZoom = 0.4;
    orbit.maxZoom = 4;
    orbit.maxPolarAngle = Math.PI / 2;
    orbit.update();
    orbit.saveState();
    const grid = new GridHelper(2400, 60, 0x365166, 0x223849);
    const mirror = new MirrorCast();
    scene.add(grid, mirror.root);
    const resize = new ResizeObserver(() => {
      const w = surface.clientWidth,
        h = surface.clientHeight;
      if (!w || !h) return;
      const span = Math.max(112, (115 * h) / w);
      Object.assign(camera, {
        left: (-span * w) / h,
        right: (span * w) / h,
        top: span,
        bottom: -span,
      });
      camera.updateProjectionMatrix();
      renderer.setSize(w, h, false);
    });
    resize.observe(surface);
    let last = performance.now(),
      raf = 0;
    function draw(now: number) {
      const opt = options.current;
      if (opt.playing) {
        time.current =
          (time.current +
            Math.min(0.1, (now - last) / 1000) * Number(opt.rate)) %
          duration;
        seek(time.current);
      }
      last = now;
      mirror.sample(time.current, opt.enemy, opt.enhanced);
      renderer.render(scene, camera);
      surface.dataset.mirror =
        (opt.enemy ? "red" : "blue") + (opt.enhanced ? "-double" : "-single");
      raf = requestAnimationFrame(draw);
    }
    raf = requestAnimationFrame(draw);
    return () => {
      cancelAnimationFrame(raf);
      resize.disconnect();
      orbit.dispose();
      controls.current = null;
      grid.dispose();
      mirror.dispose();
      renderer.dispose();
      if (!surface.isConnected) renderer.forceContextLoss();
    };
  }, []);

  return (
    <section className="wb-fx">
      <aside>
        <h2>镜像法术</h2>
        <div className="wb-segments" role="group" aria-label="魔镜阵营">
          <button aria-pressed={!enemy} onClick={() => setEnemy(false)}>
            友方
          </button>
          <button aria-pressed={enemy} onClick={() => setEnemy(true)}>
            敌方
          </button>
        </div>
        <div className="wb-segments" role="group" aria-label="魔镜形态">
          <button aria-pressed={!enhanced} onClick={() => setEnhanced(false)}>
            普通
          </button>
          <button aria-pressed={enhanced} onClick={() => setEnhanced(true)}>
            强化
          </button>
        </div>
        <Choice
          label="播放速度"
          value={rate}
          onChange={setRate}
          items={["0.25", "0.5", "1"].map((id) => ({ id, name: id + "×" }))}
        />
        <div className="wb-size-basis">
          <p>
            预览从通用等待结束时开始。水银在 0.5
            秒内凝成镜面，引爆时释放复制卡。
          </p>
          <p>
            {enhanced ? "错位双镜" : "单镜"} · {enemy ? "暗红" : "冷银蓝"}反光
          </p>
          <p>
            镜面直径 {mirrorDiameter} · 中心离地 {mirrorHeight} 战场单位
          </p>
        </div>
        <div className="wb-row">
          <button onClick={() => jump(0.08)}>水银汇聚</button>
          <button onClick={() => jump(0.22)}>镜面铺开</button>
          <button onClick={() => jump(0.4)}>查看成镜</button>
          <button onClick={() => jump(mirrorCharge)}>引爆首帧</button>
          <button onClick={() => jump(mirrorCharge + 0.15)}>查看碎片</button>
        </div>
      </aside>
      <div className="wb-fx-stage">
        <canvas ref={canvas} aria-label="魔镜预览" />
        <div className="wb-fx-guides">
          <div>
            <button onClick={() => controls.current?.reset()}>复位视角</button>
          </div>
        </div>
        {error && <p role="alert">{error}</p>}
        <div className="wb-row">
          <button onClick={() => play(!playing)}>
            {playing ? "暂停特效" : "播放特效"}
          </button>
          <button onClick={() => jump(time.current - secondsAt(1))}>
            前一 Tick
          </button>
          <button onClick={() => jump(time.current + secondsAt(1))}>
            后一 Tick
          </button>
          <output>
            {age.toFixed(2)} / {duration.toFixed(2)} s
          </output>
        </div>
        <input
          aria-label="特效时间"
          type="range"
          min="0"
          max={duration}
          step="any"
          value={age}
          onChange={(e) => jump(+e.target.value)}
        />
      </div>
    </section>
  );
}
