import { useState, type ReactNode } from "react";
import { Choice, Modal } from "../controls";
import type { Catalog, Room } from "../platform/api";

const actions = {
  join: ["加入好友房间", "加入房间"],
  ai: ["电脑玩家对战设置", "进入备战"],
  settings: ["房间设置", "保存设置"],
  "2v2": ["创建 2v2 组队房", "创建房间"],
  friend: ["创建好友房间", "创建房间"],
};
export type RoomSetup = keyof typeof actions;

export function RoomDialog({
  kind,
  catalog,
  room,
  busy,
  code,
  setCode,
  submit,
  close,
  errors,
}: {
  kind: RoomSetup;
  catalog: Catalog;
  room?: Room;
  busy: boolean;
  code: string;
  setCode: (code: string) => void;
  submit: (mode: string, map: string) => void;
  close: () => void;
  errors: ReactNode;
}) {
  const [title, label] = actions[kind];
  const editing = kind === "settings" ? room : undefined;
  const [mode, setMode] = useState(editing?.mode ?? (kind === "2v2" ? kind : catalog.modes[0].id));
  const options = catalog.modes.find((item) => item.id === mode)!;
  const [map, setMap] = useState(editing?.map ?? options.mapIds[0]);
  const maps = catalog.maps.filter((item) => options.mapIds.includes(item.id));
  const preview = maps.find((item) => item.id === map);

  return (
    <Modal
      title={title}
      onClose={() => {
        if (!busy) close();
      }}
    >
      <form
        noValidate
        onSubmit={(event) => {
          event.preventDefault();
          submit(mode, map);
        }}
      >
        {kind === "join" ? (
          <label>
            房间邀请码
            <input
              autoFocus
              required
              maxLength={8}
              placeholder="输入 8 位邀请码"
              value={code}
              onChange={(event) => setCode(event.target.value.toUpperCase())}
            />
          </label>
        ) : (
          <>
            <div key={map} className="preview-map" style={{ backgroundImage: "url(" + preview?.image + ")" }} />
            <Choice
              label="对战模式"
              value={mode}
              items={catalog.modes}
              onChange={(id) => {
                setMode(id);
                setMap(catalog.modes.find((item) => item.id === id)!.mapIds[0]);
              }}
            />
            <Choice label="对战地图" value={map} items={maps} onChange={setMap} />
            {preview?.desktopRecommended && <small>三条兵线覆盖较大，建议在电脑上游玩。</small>}
          </>
        )}
        {errors}
        <button className="gold" disabled={busy}>
          {label} →
        </button>
      </form>
    </Modal>
  );
}
