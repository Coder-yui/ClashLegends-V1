import type { ReactNode } from "react";
import { FullscreenButton } from "../platform/fullscreen";
import { href } from "../platform/api";

export function MatchLoading({
  game = false,
  status = "正在连接战场…",
  error,
  progress,
  back,
  children,
}: {
  game?: boolean;
  status?: string;
  error?: string;
  progress?: { completed: number; total: number };
  back?: ReactNode;
  children?: ReactNode;
}) {
  return (
    <section className="match-loading" aria-label={game ? "游戏加载" : "对局加载"}>
      <div className="loading-tools">
        {back}
        <FullscreenButton />
      </div>
      <div className="loading-status">
        <div className="loading-seal" aria-hidden="true">
          <img src="/play/media/crest.webp" alt="" />
        </div>
        <h1>{error
          ? "暂时无法进入" + (game ? "游戏" : "对局")
          : game ? "正在准备游戏资源…" : "正在加载对局…"}</h1>
        <p role={error ? "alert" : "status"}><span key={error || status}>{error || status}</span></p>
        {!error && (
          <div
            className="loading-progress"
            role="progressbar"
            aria-label={status}
            aria-valuemin={0}
            aria-valuemax={progress?.total || 1}
            aria-valuenow={progress?.total ? progress.completed : undefined}
          >
            <span
              style={
                progress?.total
                  ? { width: (100 * progress.completed) / progress.total + "%" }
                  : undefined
              }
            />
          </div>
        )}
        {error && (
          <div className="footer-actions">
            {children}
            {!game && (
              <a className="outline" href={href()}>返回大厅</a>
            )}
          </div>
        )}
      </div>
    </section>
  );
}
