import { useEffect, useRef, useState } from "react";
import { openSocket, type Card } from "../platform/api";
import type { Frame } from "../battle/frame";
import { FrameStream, type BattleEvent } from "../battle/presentation";

export type TestFrame = Frame & {
  lab: {
    epoch: number;
    paused: boolean;
    speed: number;
    selected: number | null;
    members: number[] | null;
    skill: string | null;
  };
};

export function useLaboratory(connection: number) {
  const ws = useRef<WebSocket | null>(null);
  const [frame, setFrame] = useState<TestFrame>(),
    [extras, setExtras] = useState<Card[]>([]),
    [events, setEvents] = useState<BattleEvent[]>([]);
  const [error, setError] = useState(""),
    [ended, setEnded] = useState(false);
  useEffect(() => {
    let active = true;
    const stream = new FrameStream();
    const socket = openSocket("workbench/live");
    ws.current = socket;
    setFrame(undefined);
    setEvents([]);
    setError("");
    setEnded(false);
    socket.onmessage = (e) => {
      if (!active) return;
      const data = JSON.parse(e.data);
      if (data.type === "objects") {
        setExtras(data.cards);
        return;
      }
      if (data.type === "error") {
        setError(data.message);
        return;
      }
      if (data.type !== "frame") return;
      const f = data as TestFrame;
      const { frame, incoming, reset } = stream.read(f, f.lab.epoch);
      // The inspector may list historical events. Only fresh events can play.
      if (reset) setEvents(f.presentation.events.slice(-80));
      else if (incoming.length) setEvents((previous) => [...previous, ...incoming].slice(-80));
      setFrame(frame);
    };
    socket.onclose = () => {
      if (active) {
        setEnded(true);
        setError("实验连接已断开，重新连接可打开新的实验场。");
      }
    };
    return () => {
      active = false;
      ws.current = null;
      socket.close();
    };
  }, [connection]);
  function send(command: object) {
    if (ws.current?.readyState === WebSocket.OPEN) {
      setError("");
      ws.current.send(JSON.stringify(command));
    }
  }
  return { frame, extras, events, error, ended, send };
}
