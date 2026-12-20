//! One authoritative simulation per frozen match. Only the host chooses teams and ticks.
mod frame;
mod metrics;
mod presentation;
pub mod replay;
mod simulation;
mod socket;
pub mod workbench;

use super::*;
use axum::extract::ws::{Message, WebSocket, WebSocketUpgrade};
#[cfg(test)]
use clash_battle_core::classic::replay::RULESET;
use clash_battle_core::{
    classic::{ClassicMatch, MatchError, MatchView},
    Point, Team, TICKS_PER_SECOND,
};
use frame::{field_frame, SeatFrame, PROTOCOL};
use serde::{Deserialize, Serialize};
pub use simulation::compatible;
use simulation::{Batch, Command, Logged, Simulation};
use std::{collections::HashMap, time::Duration};
use tokio::sync::{mpsc, oneshot, watch, Mutex, OnceCell};

const TEAMS: [Team; 2] = [Team::Blue, Team::Red];
type HostSlot = Arc<OnceCell<Result<Host>>>;
pub type Hosts = Arc<Mutex<HashMap<String, HostSlot>>>;
#[derive(Clone)]
pub struct Host {
    frames: Vec<watch::Sender<Arc<SeatFrame>>>,
    ready: Vec<watch::Sender<()>>,
    queue: mpsc::Sender<Request>,
}

struct Request {
    input: Logged,
    reply: oneshot::Sender<std::result::Result<u64, &'static str>>,
}
// Persist exactly the result sent in the final frame. No seat sees another
// player's card totals while either the live game or a replay is in progress.
fn outcome(game: &ClassicMatch) -> Option<Value> {
    let out = game.result()?;
    Some(json!({
        "winner": out.winner.map(Team::index),
        "reason": format!("{:?}", out.reason),
        "tick": game.tick(),
        "stats": game.stats(),
    }))
}
pub async fn initialize(app: &App) -> Result<deadpool_postgres::Object> {
    // This deployment serves both peers from one lobby process. Hold ownership
    // across recovery so a second process cannot advance the same database.
    let lease = app.db.get().await?;
    if !lease
        .query_one("SELECT pg_try_advisory_lock(43017, 1)", &[])
        .await?
        .get::<_, bool>(0)
    {
        return Err(fail("此大厅数据库已有运行中的对局宿主"));
    }
    // Preserve saved collection presets. Old, still-open rooms need playable
    // loadouts before either seat can confirm a new round.
    for row in lease
        .query("SELECT id FROM rooms WHERE data->>'status'='open'", &[])
        .await?
    {
        let mut db = app.db.get().await?;
        let tx = db.transaction().await?;
        let mut room = room::fetch(&tx, &row.get::<_, String>(0)).await?;
        if room.status == "open" && room.migrate_decks(&app.catalog)? {
            room::store(&tx, &mut room).await?;
            tx.commit().await?;
        }
    }
    // Incompatible logs stay intact for the pinned host. Never run a new bot or
    // new content against a historical match and silently change its outcome.
    let rows = lease
        .query(
            "SELECT id,config FROM matches WHERE status='claimed' AND result IS NULL",
            &[],
        )
        .await?;
    for row in rows {
        let id: String = row.get(0);
        if compatible(&row.get(1), &app.catalog) {
            host(app, &id).await?;
        } else {
            eprintln!("battle {id} requires its archived rules host");
        }
    }
    Ok(lease)
}

async fn host(app: &App, mid: &str) -> Result<Host> {
    let slot = app
        .battles
        .lock()
        .await
        .entry(mid.to_owned())
        .or_default()
        .clone();
    let host = slot.get_or_init(|| load_host(app, mid)).await.clone();
    if host.is_err() {
        let mut hosts = app.battles.lock().await;
        if hosts
            .get(mid)
            .is_some_and(|entry| Arc::ptr_eq(entry, &slot))
        {
            hosts.remove(mid);
        }
    }
    host
}

async fn load_host(app: &App, mid: &str) -> Result<Host> {
    let db = app.db.get().await?;
    let row = db.query_opt("SELECT config,status,battle_tick,inputs FROM matches WHERE id=$1 AND status <> 'withdrawn' AND result IS NULL", &[&mid]).await?.ok_or_else(|| fail("对局已结束"))?;
    let cfg: Value = row.get(0);
    let started = row.get::<_, String>(1) == "claimed";
    drop(db);
    let rid = cfg["roomId"]
        .as_str()
        .ok_or_else(|| fail("缺少比赛房间"))?
        .to_owned();
    let catalog = app.catalog.clone();
    let sim = tokio::task::spawn_blocking(move || {
        let mut sim = Simulation::load(&cfg, &catalog)?;
        sim.restore(row.get(2), decode(row.get(3))?)?;
        Ok::<_, Error>(sim)
    })
    .await
    .map_err(|_| fail("战斗恢复任务中断"))??;
    let frames: Vec<_> = (0..sim.ai.len())
        .map(|seat| watch::channel(Arc::new(SeatFrame::new(&sim, seat, started))).0)
        .collect();
    let ready: Vec<_> = (0..sim.ai.len()).map(|_| watch::channel(()).0).collect();
    let (queue, rx) = mpsc::channel(64);
    let handle = Host {
        frames: frames.clone(),
        ready: ready.clone(),
        queue,
    };
    let app = app.clone();
    let mid = mid.to_owned();
    tokio::spawn(async move {
        if let Err(e) = drive(&app, &mid, &rid, sim, started, frames, ready, rx).await {
            eprintln!("battle {mid}: {}", e.1);
        }
        app.battles.lock().await.remove(&mid);
    });
    Ok(handle)
}

async fn start(app: &App, mid: &str, rid: &str) -> Result<bool> {
    let mut db = app.db.get().await?;
    let tx = db.transaction().await?;
    let mut r = room::fetch(&tx, rid).await?;
    if r.match_id.as_deref() != Some(mid) || r.status != "locked" {
        return Ok(false);
    }
    if tx
        .query_opt("SELECT * FROM claim_pending_match($1)", &[&mid])
        .await?
        .is_none()
    {
        return Ok(false);
    }
    r.status = "playing".into();
    room::store(&tx, &mut r).await?;
    tx.commit().await?;
    room::notify(app, &r);
    Ok(true)
}
async fn finish(
    app: &App,
    mid: &str,
    rid: &str,
    result: Value,
    batch: Value,
    tick: i32,
) -> Result<()> {
    let mut db = app.db.get().await?;
    let tx = db.transaction().await?;
    let mut r = room::fetch(&tx, rid).await?;
    tx.execute("UPDATE matches SET result=$2, inputs=inputs || $3, battle_tick=$4 WHERE id=$1 AND result IS NULL", &[&mid,&result,&batch,&tick]).await?;
    if r.match_id.as_deref() == Some(mid) {
        r.status = "open".into();
        r.round += 1;
        r.match_id = None;
        r.reset_ready();
        room::store(&tx, &mut r).await?;
    }
    tx.commit().await?;
    room::notify(app, &r);
    Ok(())
}

async fn drive(
    app: &App,
    mid: &str,
    rid: &str,
    mut sim: Simulation,
    mut started: bool,
    frames: Vec<watch::Sender<Arc<SeatFrame>>>,
    ready: Vec<watch::Sender<()>>,
    mut rx: mpsc::Receiver<Request>,
) -> Result<()> {
    let mut clock = tokio::time::interval(Duration::from_millis(clash_battle_core::TICK_MS));
    clock.set_missed_tick_behavior(tokio::time::MissedTickBehavior::Delay);
    let mut idle = 0;
    let mut metrics = metrics::Ticks::enabled();
    loop {
        clock.tick().await;
        if !started {
            if !sim
                .ai
                .iter()
                .zip(&ready)
                .all(|(&ai, r)| ai || r.receiver_count() > 0)
            {
                while let Ok(request) = rx.try_recv() {
                    let _ = request.reply.send(Err("正在等待所有玩家进入战场"));
                }
                idle += 1;
                if idle % TICKS_PER_SECOND == 0
                    && (frames.iter().all(|f| f.receiver_count() == 0)
                        || app
                            .db
                            .get()
                            .await?
                            .query_opt(
                                "SELECT id FROM matches WHERE id=$1 AND status='pending'",
                                &[&mid],
                            )
                            .await?
                            .is_none())
                {
                    return Ok(());
                }
                continue;
            }
            if !start(app, mid, rid).await? {
                return Ok(());
            }
            started = true;
        }
        let began = std::time::Instant::now();
        let mut requests = Vec::new();
        while let Ok(req) = rx.try_recv() {
            requests.push(req);
        }
        let mut inputs: Vec<_> = requests.iter().map(|r| r.input).collect();
        inputs.extend(sim.decisions());
        let has_inputs = !inputs.is_empty();
        let receipts = sim.step(&inputs);
        let tick = sim.game.tick();
        let log = if inputs.is_empty() {
            json!([])
        } else {
            json!([Batch { tick, inputs }])
        };
        let simulated = std::time::Instant::now();
        if let Some(result) = outcome(&sim.game) {
            finish(app, mid, rid, result, log, tick as i32).await?;
        } else if has_inputs || tick % TICKS_PER_SECOND == 0 {
            app.db
                .get()
                .await?
                .execute(
                    "UPDATE matches SET battle_tick=$2,inputs=inputs || $3 WHERE id=$1",
                    &[&mid, &(tick as i32), &log],
                )
                .await?;
        }
        let durable = std::time::Instant::now();
        for (seat, frame) in frames.iter().enumerate() {
            if !sim.ai[seat] {
                frame.send_replace(Arc::new(SeatFrame::new(&sim, seat, true)));
            }
        }
        for (request, receipt) in requests.into_iter().zip(receipts) {
            let _ = request.reply.send(receipt.map_err(explanation));
        }
        if let Some(metrics) = &mut metrics {
            metrics.record(
                mid,
                tick,
                began,
                simulated,
                durable,
                sim.game.result().is_some(),
            );
        }
        if sim.game.result().is_some() {
            return Ok(());
        }
    }
}

pub async fn live(
    State(app): State<App>,
    h: HeaderMap,
    Path(mid): Path<String>,
    ws: WebSocketUpgrade,
) -> Result<Response> {
    session::check_origin(&h)?;
    let p = player(&app, &h).await?;
    let db = app.db.get().await?;
    let row = db
        .query_opt(
            "SELECT config,result FROM matches WHERE id=$1 AND status <> 'withdrawn'",
            &[&mid],
        )
        .await?
        .ok_or_else(|| fail("对局已结束"))?;
    let cfg: Value = row.get(0);
    let seat = cfg["seats"]
        .as_array()
        .and_then(|s| s.iter().position(|v| v["player"] == p && v["ai"] == false))
        .ok_or_else(|| fail("你没有这场比赛的席位"))?;
    drop(db);
    if let Some(result) = row.get::<_, Option<Value>>(1) {
        return Ok(ws.on_upgrade(move |mut socket| async move {
            let _ = socket
                .send(Message::Text(
                    json!({"type":"result","result":result}).to_string().into(),
                ))
                .await;
        }));
    }
    let host = host(&app, &mid).await?;
    let frames = host.frames[seat].subscribe();
    Ok(ws.max_message_size(1024).on_upgrade(move |socket| {
        socket::stream(socket, seat, frames, host.ready[seat].clone(), host.queue)
    }))
}

fn explanation(e: MatchError) -> &'static str {
    match e {
        MatchError::Timing => "指令已超出排程时间，请重试",
        MatchError::Gold => "金币不足",
        MatchError::Placement => "无法在这里部署，请选择己方空地",
        MatchError::StaleHand | MatchError::Sequence => "手牌已更新，请重新选择",
        MatchError::NoAbility => "主动技能当前不可用",
        MatchError::Rule(clash_battle_core::Error::Cooldown) => "技能正在冷却",
        MatchError::Rule(clash_battle_core::Error::Controlled) => "单位正在部署或被控制",
        _ => "当前无法执行此操作",
    }
}
#[cfg(test)]
mod tests;
