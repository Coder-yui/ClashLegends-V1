import { RoomDialog, type RoomSetup } from "./lobby/room-dialog";
import { Settings } from "./lobby/settings";
import { FullscreenButton } from "./platform/fullscreen";
import { installLobbySounds } from "./platform/mixer";
import { useLocation, installNavigation } from "./platform/navigation";
import { PlayerProfile, avatarImage } from "./lobby/profile";
import { useLobbySession } from "./app/use-lobby-session";
import { roomLoadout } from "./platform/player-data";
import { Hall } from "./lobby/hall";
import { GameIcon } from "./game-icon";
import { RoomPage } from "./lobby/room-page";
import { Recordings, ReplayPage } from "./recordings/recordings";
import { MatchPage } from "./match/match-page";
import { MatchLoading } from "./match/match-loading";
import { preparedGameVersion } from "./app/game-startup";
import {
  lazy,
  Suspense,
  useEffect,
  useRef,
  useState,
} from "react";
import { createRoot } from "react-dom/client";
import { api, go, href, updateRoom } from "./platform/api";
import type { Room } from "./platform/api";
import { Editor } from "./preparation/editor";
import "./style.css";

const Workbench = lazy(() => import("./workbench"));

function App({ url }: { url: string }) {
  const invite = new URL(url).searchParams.get("invite");
  const [profileOpen, showProfile] = useState(false);
  const [settingsOpen, showSettings] = useState(false);
  const [dialog, setDialog] = useState<RoomSetup | "">(""),
    [code, setCode] = useState(invite ?? ""),
    [err, setError] = useState(""),
    [busy, setBusy] = useState(false);
  const lock = useRef(false);
  const [firstLaunch] = useState(() => !preparedGameVersion);
  const {
    page, key, session, catalog, room, match, online, boot, startupProgress,
    refresh, reloadFields, retryStartup, isCurrent,
  } = useLobbySession(url, setError);
  useEffect(() => {
    if (boot && invite) setDialog("join");
  }, [boot, invite]);

  async function run(fn: () => Promise<void>) {
    if (lock.current) return;
    lock.current = true;
    setBusy(true);
    setError("");
    try {
      await fn();
    } catch (e) {
      setError((e as Error).message);
      await refresh().catch(() => {});
    } finally {
      lock.current = false;
      setBusy(false);
    }
  }
  async function enter(mode: string, map: string) {
    if (dialog === "settings" && room) {
      await updateRoom(room, "settings", { mode, map });
      setDialog("");
      await refresh();
      return;
    }
    if (dialog === "join" && !/^[0-9a-f]{8}$/i.test(code.trim())) {
      setError("请输入 8 位房间邀请码");
      return;
    }
    const deck = session && catalog ? roomLoadout(session, catalog) : undefined;
    const r =
      dialog === "join"
        ? await api<Room>("join", { code, deck })
        : await api<Room>("rooms", {
            kind: dialog === "2v2" ? "friend" : dialog,
            mode,
            map,
            deck,
          });
    if (isCurrent())
      go(r.matchId ? "matches/" + r.matchId : "rooms/" + r.id);
  }
  async function action(a: string, data: object = {}) {
    if (!room) return;
    const r = await updateRoom(room, a, data);
    if (!isCurrent()) return;
    if (a === "leave") {
      go();
      return;
    }
    if (r.matchId) {
      go("matches/" + r.matchId);
      return;
    }
    await refresh();
  }
  function setup(kind: RoomSetup) {
    setError("");
    setDialog(kind);
  }
  const errors = err && (
    <div role="alert" className="error">
      {err}{" "}
      <button onClick={() => setError("")} aria-label="关闭提示">
        ×
      </button>
    </div>
  );
  const hall = !page;
  const workbench =
    catalog?.workbench &&
    session &&
    (!session.accountsEnabled || session.role === "admin");
  if (hall && !boot && (firstLaunch || (catalog?.startup && preparedGameVersion !== catalog.startup.assetVersion))) {
    return (
      <MatchLoading
        game
        error={err}
        status={startupProgress ? "正在准备战场引擎和公共单位模型…" : "正在连接大厅…"}
        progress={startupProgress}
      >
        <button onClick={retryStartup}>重新加载资源</button>
      </MatchLoading>
    );
  }
  if (page === "matches" && (!catalog || !session || (!match && !boot))) {
    return <MatchLoading error={err} />;
  }
  if ((!catalog || !session) && !err) {
    return (
      <div className="route-pending" role="status">
        <img src="/play/media/crest.webp" alt="" />正在连接大厅…
      </div>
    );
  }
  return (
    <>
      <header>
        <div className="top">
          <a className="brand" href={href()} aria-label="Clash Legends">
            <img src="/play/media/crest.webp" alt="" />
            <span>
              CLASH<b>LEGENDS</b>
            </span>
          </a>
          <nav aria-label="主导航">
            {([
              ["", "battle", "对战大厅"],
              ["decks", "cards", "我的卡组"],
              ["recordings", "replay", "我的录制"],
              ["workbench", "tools", "开发工作台"],
            ] as const).map(([path, icon, label]) =>
              path === "workbench" && !workbench ? null : (
                <a
                  key={path}
                  href={href(path)}
                  aria-label={label}
                  title={label}
                  aria-current={(page === path || (!path && page === "rooms")) ? "page" : undefined}
                >
                  <GameIcon name={icon} />
                  <span>{label}</span>
                </a>
              ),
            )}
          </nav>
          <div className="header-actions">
            <FullscreenButton className="fullscreen-trigger" />
            <button
              className="settings-trigger"
              disabled={!session}
              onClick={() => showSettings(true)}
              aria-label="游戏设置"
              title="游戏设置"
            >
              <GameIcon name="settings" />
            </button>
          </div>
          <button
            className="profile"
            aria-label="玩家资料"
            disabled={!session}
            onClick={() => showProfile(true)}
          >
            <img
              src={avatarImage(session?.fields?.profile?.avatar, catalog)}
              alt=""
            />
            <i className={online ? "online" : ""} />
            <span>{session?.name ?? "连接中"}</span>
          </button>
        </div>
      </header>
      <main>
        {!dialog && errors}
        {!catalog || !session ? (
          <div className="panel">
            <h2>暂时无法进入</h2>
            {err && (
              <a className="outline" href={href()}>
                返回大厅
              </a>
            )}
          </div>
        ) : hall ? (
          <Hall catalog={catalog} room={room} session={session} setup={setup} reloadFields={reloadFields} />
        ) : page === "workbench" && workbench ? (
          <Suspense fallback={<p>正在打开工作台…</p>}>
            <Workbench catalog={catalog} />
          </Suspense>
        ) : page === "recordings" && key && match ? (
          <ReplayPage match={match} catalog={catalog} />
        ) : page === "recordings" && !key ? (
          <Recordings catalog={catalog} account={!!session.role} />
        ) : page === "decks" ? (
          <Editor
            key={session.name}
            catalog={catalog}
            session={session}
            collection={key === "collection"}
            reloadFields={reloadFields}
            reload={refresh}
          />
        ) : page === "rooms" && room ? (
          room.status === "open" ? (
            <Editor
              key={session.name}
              catalog={catalog}
              session={session}
              room={room}
              online={online}
              management={
                <RoomPage
                  compact
                  catalog={catalog}
                  room={room}
                  online={online}
                  busy={busy}
                  setup={setup}
                  action={action}
                  run={run}
                />
              }
              reloadFields={reloadFields}
              reload={refresh}
            />
          ) : (
            <RoomPage
              catalog={catalog}
              room={room}
              online={online}
              busy={busy}
              setup={setup}
              action={action}
              run={run}
            />
          )
        ) : page === "matches" && match ? (
          <MatchPage
            catalog={catalog}
            match={match}
            session={session}
            settings={() => showSettings(true)}
          />
        ) : (
          <div className="panel">
            <h2>页面不存在或已离房</h2>
            <a href={href()}>返回大厅</a>
          </div>
        )}
      </main>
      {profileOpen && session && catalog && (
        <PlayerProfile
          key={session.name}
          session={session}
          catalog={catalog}
          reload={reloadFields}
          close={() => showProfile(false)}
        />
      )}
      {settingsOpen && (
        <Settings account={!!session?.role} close={() => showSettings(false)} />
      )}
      {dialog && catalog && (
        <RoomDialog
          kind={dialog}
          catalog={catalog}
          room={room}
          busy={busy}
          code={code}
          setCode={setCode}
          errors={errors}
          submit={(mode, map) => run(() => enter(mode, map))}
          close={() => {
            setError("");
            setDialog("");
          }}
        />
      )}
    </>
  );
}
function Lobby() {
  const url = useLocation();
  return <App key={url} url={url} />;
}
installLobbySounds();
installNavigation();
createRoot(document.getElementById("root")!).render(<Lobby />);
