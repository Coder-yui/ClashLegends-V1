import { useCallback, useEffect, useLayoutEffect, useRef, useState } from "react";
import { api, go, openSocket, type Catalog, type Match, type Room, type Session } from "../platform/api";
import { configurePreferences } from "../platform/preferences";
import { fieldsFor, guestKey } from "../platform/player-data";
import { prepareGame } from "./game-startup";

function matchIsCurrentRoom(room: Room | undefined, match: Match) {
  return room?.id === match.roomId && room.status === "open";
}

// App is keyed by URL. Ignore late responses after navigation and older requests
// that finish after a more recent room notification.
export function useLobbySession(url: string, setError: (message: string) => void) {
  const currentUrl = new URL(url);
  const [page = "", key = "", sub = ""] = currentUrl.pathname.replace(/^\/play\/?/, "").split("/");
  const [session, setSession] = useState<Session>(),
    [catalog, setCatalog] = useState<Catalog>(),
    [room, setRoom] = useState<Room>(),
    [match, setMatch] = useState<Match>();
  const [online, setOnline] = useState(false),
    sequence = useRef(0),
    previous = useRef<Room | undefined>(undefined);
  const [boot, setBoot] = useState(false);
  const [startupAttempt, setStartupAttempt] = useState(0);
  const [startupProgress, setStartupProgress] = useState<{ completed: number; total: number }>();
  const mounted = useRef(false);
  useLayoutEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
    };
  }, []);
  const refresh = useCallback(async () => {
    const n = ++sequence.current;
    const s = await api<Session>("session");
    const rid = page === "rooms" && key !== s.roomId ? undefined : s.roomId;
    const r = rid ? await api<Room>("rooms/" + rid) : undefined;
    const m =
      page === "matches" || (page === "recordings" && key) ? await api<Match>("matches/" + key) : undefined;
    if (!mounted.current || url !== location.href || n !== sequence.current) return;
    const old = previous.current;
    previous.current = r;
    if (
      r?.matchId &&
      page === "rooms" &&
      (r.status === "locked" || r.status === "playing") &&
      (sub === "deck" || old?.status === "open")
    ) {
      go("matches/" + r.matchId);
      return;
    }
    if (
      page === "matches" &&
      m?.status === "withdrawn" &&
      matchIsCurrentRoom(r, m) &&
      !new URLSearchParams(location.search).has("history")
    ) {
      go("rooms/" + r!.id);
      return;
    }
    s.fields = fieldsFor(s);
    configurePreferences(s);
    setSession(s);
    setRoom(r);
    setMatch(m);
  }, [url, page, key, sub]);
  useEffect(() => {
    let active = true;
    async function init() {
      try {
        const c = await api<Catalog>(
          page === "decks" && key === "collection" ? "catalog" : "battle/catalog",
        );
        if (!active) return;
        setCatalog(c);
        await Promise.all([
          refresh(),
          !page &&
            c.startup &&
            prepareGame(c.startup, (completed, total) => {
              if (active) setStartupProgress({ completed, total });
            }),
        ]);
        if (active) {
          setBoot(true);
        }
      } catch (e) {
        if (active) setError((e as Error).message);
      }
    }
    void init();
    return () => {
      active = false;
    };
  }, [refresh, startupAttempt]);
  useEffect(() => {
    if (!boot) return;
    let stopped = false,
      ws: WebSocket | undefined,
      retry: number;
    function connect() {
      ws = openSocket("live");
      ws.onopen = () => {
        setOnline(true);
        refresh().catch((e) => setError(e.message));
      };
      ws.onmessage = () => refresh().catch((e) => setError(e.message));
      ws.onclose = () => {
        setOnline(false);
        if (!stopped) retry = window.setTimeout(connect, 1200);
      };
    }
    connect();
    return () => {
      stopped = true;
      clearTimeout(retry);
      ws?.close();
    };
  }, [boot, refresh]);
  function readGuestFields() {
    setSession((s) => (s && !s.role ? { ...s, fields: fieldsFor(s) } : s));
  }
  async function reloadFields() {
    if (session?.role) await refresh();
    else readGuestFields();
  }
  useEffect(() => {
    const sync = (e: StorageEvent) => {
      if (e.key === "clashlegends.identity") location.reload();
      if (e.key === guestKey || e.key === null) readGuestFields();
    };
    window.addEventListener("storage", sync);
    return () => window.removeEventListener("storage", sync);
  }, [refresh]);

  function retryStartup() {
    setError("");
    setStartupProgress(undefined);
    setStartupAttempt((n) => n + 1);
  }

  return {
    page,
    key,
    session,
    catalog,
    room,
    match,
    online,
    boot,
    startupProgress,
    refresh,
    reloadFields,
    retryStartup,
    isCurrent: () => mounted.current && url === location.href,
  };
}
