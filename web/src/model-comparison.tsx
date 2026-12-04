import { useEffect, useLayoutEffect, useRef, useState } from "react";
import tiers from "../../content/unit_size_tiers.json";
import { Choice } from "./controls";
import {
  board,
  cols,
  freeCell,
  loadLayout,
  piece,
  rows,
  specs,
  storageKey,
  type Piece,
} from "./model-comparison-data";
import { comparisonScene } from "./model-comparison-scene";

const catalog = [...specs.values()].sort((a, b) =>
  a.name.localeCompare(b.name, "zh-CN"),
);
function NumericField({
  label,
  value,
  step,
  min,
  change,
}: {
  label: string;
  value: number;
  step: number;
  min: number;
  change(value: number): void;
}) {
  const [draft, setDraft] = useState(String(value));
  return (
    <label className="comparison-number">
      {label}
      <input
        type="number"
        step={step}
        min={min}
        value={draft}
        onChange={(e) => {
          setDraft(e.target.value);
          const n = e.target.valueAsNumber;
          if (Number.isFinite(n) && n >= min) change(n);
        }}
        onBlur={() => setDraft(String(value))}
        onKeyDown={(e) => {
          if (e.key === "Enter") e.currentTarget.blur();
        }}
      />
    </label>
  );
}
export default function ModelComparison() {
  const [pieces, setPieces] = useState(loadLayout);
  const [selected, select] = useState(
    () =>
      pieces.find((p) => specs.get(p.spec)?.kind === "gnar")?.id ??
      pieces[0]?.id,
  );
  const [asset, setAsset] = useState("ashe/0/0");
  const [filter, setFilter] = useState(""),
    [message, report] = useState("");
  const [error, setError] = useState("");
  const canvas = useRef<HTMLCanvasElement>(null),
    labels = useRef<HTMLDivElement>(null);
  const scene = useRef<ReturnType<typeof comparisonScene> | undefined>(
    undefined,
  );
  const current = pieces.find((p) => p.id === selected),
    spec = current && specs.get(current.spec);
  function move(id: string, col: number, row: number) {
    setPieces((list) => {
      const p = list.find((v) => v.id === id);
      if (!p) return list;
      const s = specs.get(p.spec)!;
      col = Math.max(0, Math.min(cols - s.width, col));
      row = Math.max(0, Math.min(rows - s.depth, row));
      if (p.col === col && p.row === row) return list;
      return list.map((v) => (v === p ? { ...p, col, row } : v));
    });
  }
  useLayoutEffect(() => {
    try {
      scene.current = comparisonScene(
        canvas.current!,
        labels.current!,
        select,
        move,
      );
    } catch (e) {
      setError(String(e));
    }
    return () => {
      scene.current?.dispose();
      scene.current = undefined;
    };
  }, []);
  useLayoutEffect(() => {
    scene.current?.update(pieces, selected);
  }, [pieces, selected]);
  useEffect(() => {
    try {
      localStorage.setItem(storageKey, JSON.stringify(pieces));
    } catch {
      report("当前浏览器无法保存对比布局。");
    }
  }, [pieces]);
  function edit(values: Partial<Pick<Piece, "scale" | "radius">>) {
    setPieces((list) =>
      list.map((p) => (p.id === selected ? { ...p, ...values } : p)),
    );
  }
  const query = filter.trim().toLowerCase();
  const items = catalog.filter((s) =>
    (s.name + s.profile.asset).toLowerCase().includes(query),
  );
  const addSpec = items.find((s) => s.id === asset) ?? items[0];
  return (
    <section className="comparison-layout" aria-label="模型对比">
      <div className="comparison-board">
        <canvas
          ref={canvas}
          aria-label="模型部署网格"
          tabIndex={0}
          onKeyDown={(e) => {
            if (!current) return;
            const offset: Record<string, [number, number]> = {
              ArrowUp: [-1, 0],
              ArrowDown: [1, 0],
              ArrowLeft: [0, 1],
              ArrowRight: [0, -1],
            };
            const delta = offset[e.key];
            if (delta) {
              e.preventDefault();
              move(current.id, current.col + delta[0], current.row + delta[1]);
            }
          }}
        />
        <div ref={labels} className="comparison-labels" aria-hidden="true" />
        {error && (
          <p role="alert" className="comparison-error">
            {error}
          </p>
        )}
      </div>
      <aside className="comparison-controls wb-tools">
        <section>
          <h2>场上模型</h2>
          <Choice
            label="选中模型"
            compact
            value={selected ?? ""}
            onChange={select}
            items={pieces.map((p) => ({
              id: p.id,
              name:
                specs.get(p.spec)!.name +
                " · " +
                (p.col + 1) +
                "列 " +
                (p.row + 1) +
                "行",
            }))}
          />
          {current && spec && (
            <div key={current.id} className="comparison-fields">
              <NumericField
                label={spec.native ? "模型缩放 A" : "相对当前模型倍率"}
                value={current.scale}
                min={Number.MIN_VALUE}
                step={0.0001}
                change={(scale) => edit({ scale })}
              />
              <NumericField
                label="碰撞半径"
                value={current.radius}
                step={1}
                min={0}
                change={(radius) => edit({ radius })}
              />
              <p>
                {spec.building ? `占地 ${spec.width} × ${spec.depth} 格` :
                  `体型 ${tiers.filter(t => current.radius >= t.min).at(-1)!.name}`} · 每格 {board.tile}
              </p>
              <button
                onClick={() => {
                  const rest = pieces.filter((p) => p.id !== selected);
                  setPieces(rest);
                  select(rest[0]?.id);
                }}
              >
                移出网格
              </button>
            </div>
          )}
        </section>
        <section>
          <h2>添加模型</h2>
          <input
            className="comparison-search"
            type="search"
            aria-label="搜索模型"
            placeholder="搜索名称或模型 ID"
            value={filter}
            onChange={(e) => setFilter(e.target.value)}
          />
          <Choice
            label="模型库"
            compact
            items={items}
            value={addSpec?.id ?? ""}
            onChange={setAsset}
          />
          <button
            disabled={!addSpec}
            onClick={() => {
              if (!addSpec) return;
              const cell = freeCell(addSpec, pieces);
              if (!cell) {
                report("没有足够的空格放置这个模型。");
                return;
              }
              const p = piece(addSpec, cell.col, cell.row);
              setPieces([...pieces, p]);
              select(p.id);
              report("");
            }}
          >
            添加到网格
          </button>
        </section>
        <section>
          <button onClick={() => scene.current?.reset()}>复位视角</button>
          <p>拖动模型换格，方向键微调一格。拖动空地旋转，滚轮缩放。</p>
          <p>金圈表示碰撞半径。布局和数值保存在本浏览器，供对比试调。</p>
          {message && <p role="status">{message}</p>}
        </section>
      </aside>
    </section>
  );
}
