import { useCallback, useEffect, useRef, useState } from "react";
import { openSocket, type Catalog, type Match, type Result } from "../platform/api";
import type { Frame } from "../battle/frame";
import { readBattleFrame } from "../battle/map";
import { BATTLE_PROTOCOL, FrameStream } from "../battle/presentation";
import { useMatchAssets } from "../field/use-match-assets";

type Selection = { slot: number; version: number; skill?: string };

// A pending match only sends ready after both the manifest and preview are
// prepared. Commands remain blocked from send through the post-receipt frame.
export function useLiveMatch(match: Match, catalog: Catalog) {
  const [frame, setFrame] = useState<Frame>();
  const [ended, setEnded] = useState<Result | null>(match.result);
  const [connected, setConnected] = useState(false),
    [hint, setHint] = useState("");
  const [selection, select] = useState<Selection | null>(null);
  const [pendingSlot, setPendingSlot] = useState<number | null>(null);
  const socket = useRef<WebSocket | null>(null);
  const inflight = useRef<"receipt" | "frame" | null>(null);
  const result = match.result ?? ended;
  const joinedStream = useRef<string | undefined>(undefined);
  const live = match.playable && match.status !== "withdrawn" && !result;
  const receive = live || (joinedStream.current === match.id && !ended && match.status !== "withdrawn");
  const {
    resources,
    failed,
    completed,
    total,
    retry: retryAssets,
  } = useMatchAssets(match, catalog, receive);
  const [online, setOnline] = useState(false);
  const [protocolError, setProtocolError] = useState("");
  const [greeted, setGreeted] = useState<{
    socket: WebSocket;
    preview: boolean;
  }>();
  const [prepared, setPrepared] = useState(false);
  const scenePrepared = useCallback(() => setPrepared(true), []);
  const [stream] = useState(() => new FrameStream());
  const readyForSocket = !!resources && (!greeted?.preview || prepared);
  useEffect(() => {
    if (readyForSocket && greeted?.socket.readyState === WebSocket.OPEN) {
      greeted.socket.send(JSON.stringify({ type: "ready", protocol: BATTLE_PROTOCOL }));
    }
  }, [readyForSocket, greeted]);
  useEffect(() => {
    if (!receive) return;
    joinedStream.current = match.id;
    let stopped = false,
      done = false,
      retry: number;
    function connect() {
      stream.reconnect();
      const ws = openSocket("matches/" + match.id + "/live");
      socket.current = ws;
      ws.onmessage = (e) => {
        if (stopped) return;
        const message = JSON.parse(e.data);
        if (message.type === "connected" || message.type === "frame") {
          if (message.protocol !== BATTLE_PROTOCOL) {
            done = true;
            setProtocolError(
              `网页使用对局协议 ${BATTLE_PROTOCOL}，服务端使用 ${message.protocol ?? "未知版本"}。请确认大厅服务与网页已更新到同一版本。`,
            );
            ws.close();
            return;
          }
        }
        if (message.type === "connected") {
          setOnline(true);
          setGreeted({ socket: ws, preview: message.preview === true });
          return;
        }
        if (message.type === "receipt") {
          inflight.current = "frame";
          setHint(message.error ?? "");
          if (!message.error) select(null);
          return;
        }
        if (message.type === "frame") {
          const world = readBattleFrame(
            message,
            catalog.maps.find((map) => map.id === match.map),
            match.me,
          );
          const { frame, incoming } = stream.read(world);
          for (const { fact } of incoming)
            if (fact.kind === "commandFinished") {
              const result = fact.data as { error?: string };
              if (result.error) setHint(result.error);
            }
          setFrame(frame);
          setConnected(true);
          if (inflight.current === "frame") {
            inflight.current = null;
            setPendingSlot(null);
          }
        }
        if (message.result) {
          done = true;
          setEnded(message.result);
        }
      };
      ws.onclose = () => {
        if (stopped) return;
        setConnected(false);
        setOnline(false);
        setGreeted(undefined);
        setPendingSlot(null);
        select(null);
        inflight.current = null;
        if (!done) retry = window.setTimeout(connect, 650);
      };
    }
    connect();
    return () => {
      stopped = true;
      clearTimeout(retry);
      socket.current?.close();
    };
  }, [match.id, receive]);
  const entered = resources && prepared && frame?.started && !protocolError;
  const ready = entered && connected && !result;
  function send(
    command:
      | { action: "activate"; slot: number }
      | { action: "play"; slot: number; version: number; enhanced: boolean; x: number; y: number },
  ) {
    if (!ready || !frame || inflight.current || socket.current?.readyState !== WebSocket.OPEN) return;
    if (command.action === "activate") setPendingSlot(command.slot);
    inflight.current = "receipt";
    socket.current.send(
      JSON.stringify({
        ...command,
        inputTick: frame.tick,
        sequence: frame.ack + 1,
      }),
    );
  }

  return {
    frame,
    result,
    live,
    connected,
    online,
    protocolError,
    entered,
    ready,
    resources,
    prepared,
    scenePrepared,
    failed,
    completed,
    total,
    retryAssets,
    selection,
    select,
    pendingSlot,
    hint,
    setHint,
    send,
    canPlay: () => !!ready && !inflight.current,
  };
}
