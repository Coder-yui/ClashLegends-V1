// Exercise the public workbench socket, real battle renderer and health-bar canvas.
import assert from "node:assert/strict";
import { chromium } from "playwright-core";

const browser = await chromium.launch({ channel: "chrome" });
try {
  const page = await browser.newPage({
    viewport: { width: 1080, height: 820 },
  });
  const errors = [];
  page.on("pageerror", (e) => {
    errors.push(e.message);
    console.error(e.message);
  });
  page.on("console", (m) => {
    if (m.type() === "log") console.log(m.text());
  });
  await page.addInitScript(() => {
    let renderer;
    window.__THREE_DEVTOOLS__ = new EventTarget();
    window.__THREE_DEVTOOLS__.addEventListener("observe", ({ detail }) => {
      if (detail.domElement?.classList.contains("battle-models")) renderer = detail;
    });
    // Count parts with pixels that pass the real battlefield depth test.
    window.visibleSwordParts = async () => {
      const gl = renderer.getContext();
      const draw = renderer.renderBufferDirect;
      const queries = [];
      renderer.renderBufferDirect = function (camera, scene, geometry, material, mesh, group) {
        if (renderer.getRenderTarget() || !mesh.isSkinnedMesh || !["Body", "Shoulder", "Sword"].includes(material.name))
          return draw.call(this, camera, scene, geometry, material, mesh, group);
        const query = gl.createQuery();
        queries.push([material.name, query]);
        gl.beginQuery(gl.ANY_SAMPLES_PASSED, query);
        try {
          return draw.call(this, camera, scene, geometry, material, mesh, group);
        } finally {
          gl.endQuery(gl.ANY_SAMPLES_PASSED);
        }
      };
      try {
        await new Promise(resolve => document.addEventListener("battle-render", resolve, { capture: true, once: true }));
        renderer.renderBufferDirect = draw;
        for (let i = 0; i < 120; i++) {
          if (queries.every(([, q]) => gl.getQueryParameter(q, gl.QUERY_RESULT_AVAILABLE))) {
            return queries.filter(([, q]) => gl.getQueryParameter(q, gl.QUERY_RESULT)).map(([name]) => name).sort();
          }
          await new Promise(requestAnimationFrame);
        }
        throw Error("Aatrox visibility query timed out");
      } finally {
        renderer.renderBufferDirect = draw;
        for (const [, q] of queries) gl.deleteQuery(q);
      }
    };
    const Socket = WebSocket;
    window.WebSocket = class extends Socket {
      constructor(...args) {
        super(...args);
        if (!String(args[0]).endsWith("/workbench/live")) return;
        let pending;
        window.edit = (command) =>
          new Promise((resolve, reject) => {
            pending = { resolve, reject, command };
            this.send(JSON.stringify(command));
          });
        this.addEventListener("message", (e) => {
          const f = JSON.parse(e.data);
          if (f.type === "error")
            pending?.reject(
              Error(f.message + " " + JSON.stringify(pending.command)),
            );
          if (f.type !== "frame") return;
          window.frame = f;
          pending?.resolve();
          pending = undefined;
        });
      }
    };
    const rect = CanvasRenderingContext2D.prototype.fillRect;
    CanvasRenderingContext2D.prototype.fillRect = function (x, y, w, h) {
      if (this.fillStyle === "#ff8440" && y === 8.25 && h === 3)
        window.resourceWidth = w;
      return rect.call(this, x, y, w, h);
    };
    document.addEventListener(
      "battle-render",
      (e) => {
        window.paint = { ...e.detail, resourceWidth: window.resourceWidth };
        window.resourceWidth = undefined;
      },
      true,
    );
  });
  await page.goto(
    (process.env.LOBBY_URL ?? "http://127.0.0.1:4317") +
      "/play/workbench?animationTrace",
  );
  await page.waitForFunction(
    () =>
      window.frame && !window.frame.lab.paused && window.paint?.actions?.length,
  );
  await page.getByRole("button", { name: "暂停战斗" }).click();
  await page.waitForFunction(() => window.frame.lab.paused);
  const results = await page.evaluate(async () => {
    const edit = window.edit;

    const sword = () => window.frame.units.find((u) => u.kind === "aatrox");
    const check = (test, why) => {
      if (!test)
        throw Error(
          why +
            " " +
            JSON.stringify({
              tick: window.frame.tick,
              sword: sword(),
              pose: pose()?.clip,
            }),
        );
    };
    const pose = () => window.paint.actions.find((a) => a.id === sword()?.id);
    async function painted() {
      // The socket snapshot can precede React's next canvas paint.
      const tick = window.frame.tick;
      for (let i = 0; i < 180; i++) {
        await new Promise(requestAnimationFrame);
        if (window.paint.tick === tick && pose()) return;
      }
      throw Error(
        "missing workbench paint " +
          JSON.stringify({
            tick,
            latest: window.frame.tick,
            shown: window.paint.tick,
            lab: window.frame.lab,
            units: window.frame.units.map((u) => [u.kind, u.id]),
            actors: window.paint.actions,
          }),
      );
    }
    async function step() {
      await edit({ action: "step" });
      await painted();
    }
    async function until(condition, max = 320) {
      for (let i = 0; i < max; i++) {
        if (condition()) return;
        await step();
      }
      check(condition(), "condition timed out");
    }
    const scene = (name, skill = null) =>
      edit({ action: "scene", scene: name, card: "aatrox", team: 0, skill });
    const deploy = (card, team, x, y) =>
      edit({ action: "deploy", card, skill: null, team, x, y });
    async function remove(id) {
      await edit({ action: "select", id });
      await edit({ action: "kill", id });
    }
    const hits = () =>
      (window.frame.presentation.events ?? []).filter(
        (e) =>
          e.tick === window.frame.tick &&
          e.fact.kind === "damage" &&
          e.fact.data.source === sword()?.id &&
          e.fact.data.contact,
      );
    const summary = {};
    await edit({ action: "clear" });
    await deploy("aatrox", 0, 460, 1140);
    await painted();
    for (const tick of [0, 6, 24]) {
      while (window.frame.tick < tick) await step();
      const parts = await window.visibleSwordParts();
      check(parts.join() === (tick === 0 ? "" : "Body,Shoulder,Sword"),
        "wrong visible parts beside the allied nexus at tick " + tick + ": " + parts);
    }
    await edit({ action: "clear" });
    await deploy("malphite", 1, 140, 580);
    await deploy("aatrox", 0, 140, 700);
    let clips = [],
      releases = [];
    await until(() => {
      if (hits().length) {
        const { clip, time } = pose();
        const marker = {
          Attack1: 11 / 30,
          Attack2: 9 / 30,
          Attack3: 7.5 / 30,
          Passive_Attack: 12 / 30,
        }[clip];
        check(
          sword().attack.release === window.frame.tick &&
            sword().attack.release - sword().attack.start === 4 &&
            Math.abs(time - marker) < 0.001,
          "displayed contact diverged from 2D release",
        );
        clips.push(clip);
        releases.push(window.frame.tick);
      }
      return clips.length === 8;
    });
    check(
      clips.join() ===
        "Attack1,Attack2,Attack3,Passive_Attack,Attack2,Attack3,Attack2,Passive_Attack",
      "two ground cycles " + clips,
    );
    check(releases.join() === "26,48,70,92,114,136,158,180", "changed 2D release ticks: " + releases.join());
    summary.ground = { clips, releases };
    console.log("two ground cycles", clips.join());

    await edit({ action: "transform" });
    await step();
    check(
      sword().alternateForm && !sword().bar?.resource,
      "unequipped preview showed a duration bar",
    );

    // Leave combat with the sword drawn, then let the full sheathing bridge finish.
    await scene("duel");
    await until(() => hits().length);
    await remove(hits()[0].fact.data.target);
    await step();
    const sheathe = sword().visual.swordDrawnUntil;
    await until(() => window.frame.tick >= sheathe - 1);
    check(pose().clip === "Run_Base", "sheathed too early");
    await step();
    check(
      pose().clip === "Aatrox_ReSheath_fullbody_anm",
      "missing three-second bridge",
    );
    let sheatheFx = false;
    await until(() => {
      sheatheFx ||= window.paint.effects.some(
        (f) => f.system === "aatrox/passive_sheathe",
      );
      return pose().clip === "Aatrox_sheath_run01_anm";
    });
    check(sheatheFx, "missing native frame-24 sheathing effect");
    summary.sheatheTick = sheathe;
    console.log("sheathed", sheathe);

    await scene("duel");
    await until(() => hits().length);
    await remove(hits()[0].fact.data.target);
    await until(() => pose()?.clip === "Aatrox_ReSheath_fullbody_anm");
    // Leave room for both footprints while remaining within attack range.
    await deploy("training_dummy", 1, sword().x + 75, sword().y);
    await until(() => hits().length);
    check(
      pose().clip === "Attack2",
      "interrupted fold drew the blade a second time",
    );
    summary.interruptedFold = pose().clip;

    await scene("duel");
    await until(() => hits().length);
    await remove(hits()[0].fact.data.target);
    await until(() => pose()?.clip === "Aatrox_ReSheath_fullbody_anm");
    await edit({ action: "select", id: sword().id });
    await edit({ action: "control", kind: "stun" });
    await step();
    check(pose().clip === "Idle1", "stun during the moving fold did not stop the feet");
    summary.stunnedFold = pose().clip;

    // Use a real lane tower. Remove it after the fourth contact to force a chase.
    await edit({ action: "clear" });
    const tower = window.frame.units.find(
      (u) => u.kind === "princess_tower" && u.team === 1,
    );
    await deploy("aatrox", 0, tower.x, tower.y + 120);
    let towerHits = 0;
    await until(() => {
      for (const e of hits()) {
        check(
          e.fact.data.target === tower.id && !e.fact.data.contact.passive,
          "unexpected tower attack",
        );
        towerHits++;
      }
      return towerHits === 4;
    });
    check(
      sword().visual.deathbringerReady && pose().clip !== "Passive_Attack",
      "tower consumed passive",
    );
    const origin = { x: sword().x, y: sword().y };
    await deploy("malphite", 1, origin.x + 185, origin.y);
    await remove(tower.id);
    await until(() => pose()?.clip === "Passive_Run");
    await deploy("training_dummy", 1, sword().x, sword().y + 165);
    const building = window.frame.lab.selected;
    // remove() changed the workbench selection to the old tower; find the live troop.
    const troop = window.frame.units.find(u => u.team === 1 && u.kind === "malphite");
    await remove(troop.id);
    await step();
    let buildingRun = 0;
    await until(() => {
      if (sword().attack) return true;
      check(sword().target === building && pose().clip === "Passive_Run", "lost passive run approaching a building");
      buildingRun++;
      return false;
    });
    await until(() => hits().length);
    check(buildingRun > 0 && sword().visual.deathbringerReady &&
      !hits()[0].fact.data.contact.passive, "building consumed passive");
    await deploy("malphite", 1, sword().x + 205, sword().y);
    await remove(building);
    let chased = false;
    await until(() => {
      chased ||= pose()?.clip === "Passive_Run" && sword()?.visual.deathbringerReady;
      return hits().some((e) => e.fact.data.contact.passive);
    });
    check(
      chased &&
        pose().clip === "Passive_Attack" &&
        !sword().visual.deathbringerReady,
      "chase into passive thrust",
    );
    console.log("tower and chase", towerHits);
    summary.tower = { towerHits, buildingRun, chased, thrustAt: window.frame.tick };

    await scene("duel", "aatrox.world-ender");
    await until(() => window.frame.tick >= 28);
    check(!sword().bar?.resource, "resource shown before cast");
    await edit({ action: "cast" });
    const cast = window.frame.tick;
    await step();
    check(
      sword().bar.resource.join() === "200,200" &&
        window.paint.resourceWidth > 0,
      "full duration bar",
    );
    const width = window.paint.resourceWidth;
    clips = [];
    await until(() => {
      if (hits().length) clips.push(pose().clip);
      const range = sword()?.visual.worldEnder;
      if (range) {
        const expected = Math.min(1, (range[1] - window.frame.tick) / 200);
        check(
          Math.abs(window.paint.resourceWidth / width - expected) < 0.001,
          "rendered duration diverged from expiry",
        );
      }
      return clips.length === 4;
    });
    check(
      clips.join() ===
        "Passive_Attack_Ult,Attack1_Ult,Attack2_Ult,Passive_Attack_Ult",
      "ultimate cycle " + clips,
    );
    await until(() => !sword().alternateForm);
    check(
      !sword().bar?.resource && window.paint.resourceWidth === undefined,
      "resource remained during exit",
    );
    summary.ultimate = { cast, clips, exit: window.frame.tick };

    // Isolate kill credit from tower fire, then introduce the two victims
    // when both a five-second addition and a capped refresh are observable.
    await edit({ action: "clear" });
    await edit({ action: "deploy", card: "aatrox", skill: "aatrox.world-ender", team: 0, x: 460, y: 1140 });
    await until(() => window.frame.tick >= 35);
    await edit({ action: "cast" });
    await step();
    let end = sword().visual.worldEnder[1],
      renewals = [];
    await until(() => window.frame.tick >= end - 95);
    const victimsNear = { x: sword().x, y: sword().y };
    for (const dx of [-30, 30]) await deploy("ranged_minion", 1, victimsNear.x + dx, victimsNear.y - 34);
    await until(() => {
      const next = sword().visual.worldEnder?.[1];
      check(next !== undefined, "ultimate expired before the two credited kills: " + JSON.stringify(renewals));
      if (next !== end) {
        const left = end - window.frame.tick;
        const expected = Math.min(200, left + 100);
        check(
          sword().bar.resource[0] === expected &&
            Math.abs(window.paint.resourceWidth / width - expected / 200) <
              0.001,
          "kill refresh amount",
        );
        renewals.push([left, expected]);
        end = next;
      }
      return renewals.length === 2;
    });
    check(
      renewals[0][1] - renewals[0][0] === 100 && renewals[1][1] === 200,
      "half-bar and capped renewals " + renewals,
    );
    summary.renewals = renewals;

    await edit({ action: "clear" });
    const redTower = window.frame.units.find(
      (u) => u.kind === "princess_tower" && u.team === 1,
    );
    await edit({
      action: "deploy",
      card: "aatrox",
      skill: "aatrox.world-ender",
      team: 0,
      x: redTower.x,
      y: redTower.y + 120,
    });
    await until(() => window.frame.tick >= sword().readyTick);
    await edit({ action: "cast" });
    let airTowerHits = [];
    await until(() => {
      if (hits().length) {
        check(
          hits()[0].fact.data.target === redTower.id &&
            !hits()[0].fact.data.contact.passive &&
            sword().visual.deathbringerReady &&
            pose().clip.includes("_Ult"),
          "airborne tower strike consumed passive",
        );
        airTowerHits.push(pose().clip);
      }
      return airTowerHits.length === 2;
    });
    const airOrigin = { x: sword().x, y: sword().y };
    await deploy("malphite", 1, airOrigin.x + 170, airOrigin.y);
    await remove(redTower.id);
    let airChase = false;
    await until(() => {
      airChase ||=
        pose()?.clip === "Run_Ult" && sword()?.visual.deathbringerReady;
      return hits().some((e) => e.fact.data.contact.passive);
    });
    check(
      airChase &&
        pose().clip === "Passive_Attack_Ult" &&
        !sword().visual.deathbringerReady,
      "airborne chase into thrust",
    );
    summary.ultimateTower = {
      clips: airTowerHits,
      airChase,
      thrustAt: window.frame.tick,
    };

    async function advanceTo(tick) {
      while (window.frame.tick < tick) await edit({ action: "step" });
      await painted();
    }
    async function selectSword() {
      await edit({ action: "select", id: sword().id });
    }
    const marker = {
      Attack1: 11 / 30,
      Attack2: 9 / 30,
      Attack3: 7.5 / 30,
      Passive_Attack: 12 / 30,
    };
    function groundContact(passive, normalClips = ["Attack2", "Attack3"]) {
      const hit = hits()[0]?.fact.data;
      const { clip, time } = pose();
      check(
        hit &&
          !!hit.contact.passive === passive &&
          (passive ? clip === "Passive_Attack" : normalClips.includes(clip)) &&
          window.frame.tick === sword().attack.release &&
          Math.abs(time - marker[clip]) < 0.001,
        "wrong ground contact or marker",
      );
      return clip;
    }
    // The same stop rule applies to a drag slash and to the thrust. Force the
    // target change during the real post-contact interval, while its run bridge plays.
    async function stopBeforeNextSwing(passive) {
      await scene("duel");
      let lastHeld;
      await until(() => {
        if (!hits().length) return false;
        if (["Attack2", "Attack3"].includes(pose().clip)) lastHeld = pose().clip;
        return passive ? !!hits()[0].fact.data.contact.passive : lastHeld === "Attack2";
      });
      const lastRelease = window.frame.tick;
      await remove(hits()[0].fact.data.target);
      await step();
      const bridge = passive ? "Passive_Attack_out" : "Attack_INTO_Run";
      check(pose().clip === bridge, "missing attack-to-run bridge " + bridge);
      await deploy("training_dummy", 1, sword().x + 75, sword().y);
      await selectSword();
      await step();
      const stop = [sword().x, sword().y];
      check(sword().activity === "WaitingToAttack", "cooldown stop did not interrupt " + bridge);
      await until(() => {
        if (sword().activity === "Windup") return true;
        check(sword().activity === "WaitingToAttack" && !sword().attack &&
          sword().x === stop[0] && sword().y === stop[1] && pose().clip === "Idle1",
          "movement or old swing during attack wait");
        return false;
      });
      check(sword().attack.start === window.frame.tick, "missed the first windup step");
      await until(() => hits().length);
      groundContact(false, [lastHeld === "Attack2" ? "Attack3" : "Attack2"]);
      check(window.frame.tick === lastRelease + 22, "stop changed attack interval");
      return [bridge, "Idle1", pose().clip];
    }
    summary.cooldownStops = [await stopBeforeNextSwing(false), await stopBeforeNextSwing(true)];

    // Follow the ordinary march objective across both sight and melee range.
    await edit({ action: "clear" });
    const marchTower = window.frame.units.find(u => u.kind === "princess_tower" && u.team === 1);
    await deploy("aatrox", 0, marchTower.x, marchTower.y + 375);
    await advanceTo(sword().readyTick);
    let passedSight = false;
    await until(() => {
      if (sword().attack) return true;
      check(pose().clip === "Aatrox_sheath_run01_anm" && !sword().visual.swordDraw,
        "the march tower triggered a draw");
      passedSight ||= sword().target === marchTower.id && sword().activity === "Chase";
      return false;
    });
    check(passedSight && sword().target === marchTower.id && pose().clip === "Attack1",
      "sheathed tower approach skipped its range boundary or opening slash");
    await until(() => hits().length);
    groundContact(false, ["Attack1"]);
    summary.marchTower = pose().clip;

    // A closer lane tower can keep the 2D lock when a second enemy appears.
    await edit({ action: "clear" });
    await deploy("aatrox", 0, marchTower.x, marchTower.y + 190);
    await advanceTo(sword().readyTick);
    check(sword().target === marchTower.id && pose().clip === "Aatrox_sheath_run01_anm",
      "expected a sheathed approach to a visible tower");
    await deploy("malphite", 1, sword().x + 205, sword().y);
    await step();
    check(sword().target === marchTower.id && pose().clip === "Aatrox_unsheath_anm",
      "a visible troop did not trigger draw alongside the tower");
    summary.otherEnemyNearTower = pose().clip;

    await edit({ action: "clear" });
    for (const tower of window.frame.units.filter(u => u.team === 1 && u.kind === "princess_tower"))
      await remove(tower.id);
    const nexus = window.frame.units.find(u => u.team === 1 && u.kind === "nexus");
    await deploy("aatrox", 0, nexus.x, nexus.y + 375);
    await advanceTo(sword().readyTick);
    let sawNexus = false;
    await until(() => {
      if (sword().attack) return true;
      check(pose().clip === "Aatrox_sheath_run01_anm" && !sword().visual.swordDraw,
        "marching toward the nexus triggered a draw");
      sawNexus ||= sword().activity === "Chase" && sword().target === nexus.id;
      return false;
    });
    check(sawNexus && sword().target === nexus.id && pose().clip === "Attack1", "wrong nexus opener");
    await until(() => hits().length);
    groundContact(false, ["Attack1"]);
    summary.nexus = pose().clip;

    // Observe the rendered clip throughout an uninterrupted, moving draw.
    async function movingDraw(card) {
      await edit({ action: "clear" });
      await deploy("aatrox", 0, 140, 900);
      await advanceTo(sword().readyTick + 2);
      const origin = { x: sword().x, y: sword().y };
      await deploy(card, 1, origin.x + 210, origin.y);
      await step();
      const draw = sword().visual.swordDraw;
      check(draw?.[0] === "ordinary" && draw[1] === window.frame.tick,
        "target in sight did not start a normal draw");
      let time = -1;
      while (window.frame.tick < draw[2]) {
        check(pose().clip === "Aatrox_unsheath_anm" && pose().time > time && !sword().attack,
          "moving draw was covered or its animation clock stopped");
        if (window.frame.tick >= draw[1] + 2)
          check(pose().outgoing.length === 0, "locomotion still weighted over the draw");
        time = pose().time;
        await step();
      }
      check(pose().clip === "Run_Base" && Math.hypot(sword().x-origin.x, sword().y-origin.y) > 5,
        "the draw stopped movement or failed to hand off to the held run");
      await until(() => hits().length);
      groundContact(false, ["Attack2"]);
      return [card, draw[2] - draw[1], pose().clip];
    }
    summary.movingDraw = [await movingDraw("malphite"), await movingDraw("training_dummy")];

    // An in-range opponent can interrupt the actual draw on its second tick.
    await edit({ action: "clear" });
    await deploy("aatrox", 0, 140, 900);
    await advanceTo(sword().readyTick + 2);
    check(pose().clip === "Aatrox_sheath_run01_anm", "ordinary march drew early");
    await deploy("malphite", 1, sword().x + 205, sword().y);
    await step();
    check(pose().clip === "Aatrox_unsheath_anm" && sword().visual.swordDraw?.[0] === "ordinary",
      "visible opponent did not trigger the moving draw");
    await deploy("training_dummy", 1, sword().x + 75, sword().y);
    await step();
    check(sword().attack?.start === window.frame.tick && pose().clip === "Attack1",
      "attack during draw waited for the blade");
    await until(() => hits().length);
    groundContact(false, ["Attack1"]);
    await step();
    await until(() => hits().length);
    groundContact(false, ["Attack2"]);
    summary.drawInterrupt = ["Aatrox_unsheath_anm", "Attack1", "Attack2"];

    // A second press uses the cast path. The transform button and automatic
    // expiry alone cannot detect an opening lock left over after the exit.
    await edit({ action: "clear" });
    await deploy("training_unit_dummy", 1, 460, 820);
    const postExitTarget = window.frame.lab.selected;
    await edit({ action: "deploy", card: "aatrox", skill: "aatrox.world-ender", team: 0, x: 380, y: 820 });
    await until(() => sword()?.attack?.released);
    await edit({ action: "cast" });
    await until(() => sword().alternateForm && sword().attack?.released && sword().attack.cycle >= 3);
    await edit({ action: "cast" });
    const landing = sword().visual.formStart + sword().visual.formTicks;
    check(sword().castEnd === landing, "attack lock outlasted the closing cast");
    await advanceTo(landing - 1);
    check(pose().clip === "ULT_out", "exit ended early");
    await step();
    check(sword().attack?.start === landing && sword().target === postExitTarget &&
      sword().activity === "Windup", "landing did not start the next strike");
    await until(() => {
      check(sword().x === 380 && sword().y === 820 && pose().clip === "Passive_Attack" &&
        !pose().outgoing?.some(o => /run/i.test(o.clip)), "walk inserted between exit and contact");
      return hits().some(e => e.fact.data.target === postExitTarget);
    });
    summary.recast = { landing, strike: pose().clip, hit: window.frame.tick };

    async function checkExit(ready, destination) {
      await scene("duel", "aatrox.world-ender");
      // Removing opposing objectives lets a troop genuinely idle, without any control effect.
      for (const u of window.frame.units.filter((u) => u.team === 1))
        await remove(u.id);
      await advanceTo(sword().readyTick);
      await selectSword();
      const rig = pose().rig;
      check(
        rig !== undefined && pose().wings === false,
        "ground wings must be hidden",
      );
      await edit({ action: "cast" });
      await step();
      check(
        pose().rig === rig && pose().wings,
        "casting replaced the rig or hid the wings",
      );
      if (!ready) {
        await deploy("malphite", 1, sword().x + 40, sword().y);
        await until(() => hits().some((e) => e.fact.data.contact.passive));
        await remove(hits()[0].fact.data.target);
      }
      const due = sword().visual.worldEnder[1];
      await advanceTo(due - 3);
      check(
        sword().activity === "Idle" &&
          !!sword().visual.deathbringerReady === ready &&
          !sword().visual.swordDrawnUntil,
        "unexpected airborne state",
      );
      if (destination === "chase") {
        await deploy("malphite", 1, sword().x + 215, sword().y);
        await advanceTo(due - 1);
        check(sword().activity === "Chase", "missing chase before exit");
      } else if (destination === "attack") {
        await advanceTo(due - 1);
        await deploy("malphite", 1, sword().x + 40, sword().y);
      }
      await advanceTo(due);
      const exitClip = "ULT_out";
      const sourceDuration = 23 / 30;
      const landing = due + 15;
      const origin = { x: sword().x, y: sword().y };
      for (let tick = due; tick < landing; tick++) {
        if (tick !== due) await step();
        check(
          pose().clip === exitClip &&
            pose().rig === rig &&
            pose().wings ===
              (exitClip !== "ULT_out" || pose().time < 11 / 32) &&
            Math.abs(pose().time - (sourceDuration * (tick - due)) / 15) <
              0.001 &&
            !sword().attack &&
            !hits().length &&
            !!sword().visual.deathbringerReady === ready,
          "interrupted 0.75s exit",
        );
      }
      await step();
      const landed = pose().clip;
      check(
        pose().rig === rig && !pose().wings,
        "landing replaced the rig or left wings visible",
      );
      let contact;
      if (destination === "idle") {
        const idle = "Idle1";
        check(
          landed === idle && sword().visual.swordDrawnUntil === landing + 60,
          "wrong idle landing",
        );
        await advanceTo(landing + 59);
        check(pose().clip === idle, "fold before three seconds");
        await step();
        check(
          pose().clip === (ready ? "Resheath_To_Idle" : "Idle_in_sheath"),
          "wrong idle at three seconds",
        );
        await until(() => pose().clip === "Aatrox_Idle1_anm");
        check(
          !!sword().visual.deathbringerReady === ready,
          "fold changed readiness",
        );
      } else {
        if (destination === "chase") {
          check(
            landed === (ready ? "Passive_Run" : "Run_Base") &&
              Math.hypot(sword().x - origin.x, sword().y - origin.y) > 5 &&
              sword().visual.swordDrawnUntil === landing + 60,
            "wrong moving landing",
          );
          if (ready) {
            for (const weight of [1, 0.5, 0]) {
              if (weight < 1) await step();
              const out = pose().outgoing.find((a) => a.clip === "ULT_out");
              check(
                pose().clip === "Passive_Run" &&
                  (out?.weight ?? 0) === weight &&
                  Math.abs(pose().time - (window.frame.tick - landing) / 20) <
                    0.001,
                "passive run skipped its opening or lost the native exit blend",
              );
            }
          }
        } else {
          check(
            sword().attack?.start === landing &&
              landed === (ready ? "Passive_Attack" : "Attack2"),
            "delayed attack on landing",
          );
        }
        await until(() => hits().length);
        contact = groundContact(ready);
        if (ready && destination === "attack") {
          const cycle = [];
          for (const passive of [false, false, false, true]) {
            await step();
            await until(() => hits().length);
            cycle.push(groundContact(passive));
          }
          summary.afterCarriedThrust = cycle;
        }
      }
      return { ready, destination, exitClip, landed, contact, landing };
    }
    summary.landings = [];
    for (const ready of [false, true]) {
      for (const destination of ["idle", "chase", "attack"]) {
        const result = await checkExit(ready, destination);
        summary.landings.push(result);
        console.log("ground landing", JSON.stringify(result));
      }
    }

    // Stay on the road for the entire back half of R, with no target in sight.
    await scene("duel");
    await edit({ action: "clear" });
    for (const tower of window.frame.units.filter(
      (u) => u.team === 1 && u.kind === "princess_tower",
    ))
      await remove(tower.id);
    await deploy("aatrox", 0, 140, 1150);
    await advanceTo(sword().readyTick);
    await edit({ action: "transform" });
    await deploy("malphite", 1, sword().x + 40, sword().y);
    await until(() => hits().some((e) => e.fact.data.contact.passive));
    await remove(hits()[0].fact.data.target);
    const marchLanding = sword().visual.worldEnder[1] + 15;
    await advanceTo(marchLanding - 125);
    await selectSword();
    await edit({ action: "control", kind: "root" });
    await advanceTo(marchLanding - 16);
    check(
      sword().activity === "March" && !sword().visual.swordDrawnUntil,
      "airborne marching timer",
    );
    await advanceTo(marchLanding);
    check(pose().clip === "Run_Base", "marching exit skipped drawn run");
    await advanceTo(marchLanding + 59);
    check(pose().clip === "Run_Base", "marching exit folded early");
    await step();
    check(
      pose().clip === "Aatrox_ReSheath_fullbody_anm",
      "missing marching fold",
    );
    await until(() => pose().clip === "Aatrox_sheath_run01_anm", 30);
    summary.march = {
      landing: marchLanding,
      fold: marchLanding + 60,
      backRun: window.frame.tick,
    };

    async function exitAtTower(ready) {
      await scene("duel");
      await edit({ action: "clear" });
      const tower = window.frame.units.find(
        (u) => u.kind === "princess_tower" && u.team === 1,
      );
      await edit({
        action: "deploy",
        card: "aatrox",
        skill: "aatrox.world-ender",
        team: 0,
        x: tower.x,
        y: ready ? tower.y + 120 : 940,
      });
      await advanceTo(sword().readyTick);
      await edit({ action: "cast" });
      await step();
      const expiry = sword().visual.worldEnder[1];
      if (!ready) {
        await deploy("malphite", 1, sword().x + 35, sword().y);
        await until(() => hits().some((e) => e.fact.data.contact.passive));
        await remove(hits()[0].fact.data.target);
      } else {
        await until(() => hits().some((e) => e.fact.data.target === tower.id));
      }
      await advanceTo(expiry);
      check(
        !sword().alternateForm &&
          pose().clip === "ULT_out" &&
          !!sword().visual.deathbringerReady === ready,
        "wrong readiness entering tower exit",
      );
      let strikes = 0;
      do {
        await step();
        await until(() => hits().length);
        check(
          hits()[0].fact.data.target === tower.id,
          "not striking the tower",
        );
        groundContact(false);
        strikes++;
      } while (strikes < (ready ? 2 : 4));
      check(sword().visual.deathbringerReady, "tower lost the thrust");
      await deploy("malphite", 1, sword().x + 225, sword().y);
      const unit = window.frame.lab.selected;
      await remove(tower.id);
      let chased = false;
      await until(() => {
        chased ||=
          sword().activity === "Chase" && sword().visual.deathbringerReady;
        return hits().some((e) => e.fact.data.target === unit);
      });
      check(chased, "missing chase from tower to unit");
      groundContact(true);
      check(
        !sword().visual.deathbringerReady,
        "thrust remained after hitting a unit",
      );
      return { ready, strikes, thrustAt: window.frame.tick };
    }
    summary.landingTowers = [await exitAtTower(true), await exitAtTower(false)];

    async function encounterDuringFold(moving, ready, completed, target, approach = false) {
      await scene("duel");
      await edit({ action: "clear" });
      // An isolated nexus keeps the march going beyond the fold without drawing aggro.
      for (const u of window.frame.units.filter(
        (u) => u.team === 1 && (!moving || u.kind !== "nexus"),
      ))
        await remove(u.id);
      await edit({
        action: "deploy",
        card: "aatrox",
        skill: "aatrox.world-ender",
        team: 0,
        x: moving ? 140 : 380,
        y: moving ? 1150 : 820,
      });
      await advanceTo(sword().readyTick);
      await edit({ action: "cast" });
      await step();
      if (!ready) {
        await deploy("malphite", 1, sword().x + 40, sword().y);
        await until(() => hits().some((e) => e.fact.data.contact.passive));
        await remove(hits()[0].fact.data.target);
      }
      const landing = sword().visual.worldEnder[1] + 15;
      if (moving) {
        // Leave enough road after landing to finish the fold outside nexus range.
        await advanceTo(landing - 125);
        await selectSword();
        for (let i = 0; i < 4; i++) {
          await edit({ action: "control", kind: "root" });
          await advanceTo(landing - 105 + 20 * i);
        }
      }
      const fold = landing + 60;
      await advanceTo(fold - 1);
      const drawn = ready
        ? moving
          ? "Passive_Run"
          : "Idle1"
        : moving
          ? "Run_Base"
          : "Idle1";
      check(pose().clip === drawn, "missing drawn pose before sheathing");
      await step();
      const clip = moving
        ? "Aatrox_ReSheath_fullbody_anm"
        : ready
          ? "Resheath_To_Idle"
          : "Idle_in_sheath";
      const finish = fold + (moving || ready ? 20 : 23);
      check(
        pose().clip === clip && sword().visual.swordFold[1] === finish,
        "wrong fold or deadline",
      );
      // Spawn after painting the penultimate tick, or after painting the back pose.
      const encounter = completed ? finish : finish - 2;
      await advanceTo(encounter);
      check(
        pose().clip ===
          (completed
            ? moving
              ? "Aatrox_sheath_run01_anm"
              : "Aatrox_Idle1_anm"
            : clip) && !!sword().visual.deathbringerReady === ready,
        "unexpected pre-encounter pose",
      );
      if (approach) {
        await deploy("malphite", 1, sword().x + 200, sword().y);
        await step();
        check(pose().clip === "Unsheath_to_Passive" && sword().visual.deathbringerReady,
          "sheathed pursuit did not start the passive draw");
      }
      const strikeAt = window.frame.tick + 1;
      // A building needs a clear footprint, while still within the 64-unit melee reach.
      await deploy(
        target,
        1,
        sword().x + (target === "training_dummy" ? 75 : 40),
        sword().y,
      );
      await step();
      const passive = ready && target === "malphite";
      const expected = passive
        ? "Passive_Attack"
        : completed
          ? "Attack1"
          : "Attack2";
      check(
        pose().clip === expected && sword().attack?.start === strikeAt,
        "wrong attack from fold",
      );
      await until(() => hits().length);
      groundContact(passive, [expected]);
      check(
        !!sword().visual.deathbringerReady === (ready && !passive),
        "fold consumed passive",
      );
      return {
        moving,
        ready,
        completed,
        target,
        clip,
        attack: expected,
        windup: window.frame.tick - sword().attack.start,
      };
    }
    summary.foldEncounters = [];
    for (const moving of [false, true]) {
      for (const completed of [false, true]) {
        for (const ready of [false, true]) {
          summary.foldEncounters.push(
            await encounterDuringFold(
              moving,
              ready,
              completed,
              ready ? "training_dummy" : "malphite",
            ),
          );
        }
        summary.foldEncounters.push(
          await encounterDuringFold(moving, true, completed, "malphite"),
        );
      }
    }
    summary.passiveDrawInterrupts = [];
    for (const target of ["training_dummy", "malphite"])
      summary.passiveDrawInterrupts.push(await encounterDuringFold(false, true, true, target, true));
    // Pure damage and control reset the held sword's clock. A contact during
    // the fold, or after it finishes, must not draw it again.
    await edit({ action: "clear" });
    for (const u of window.frame.units.filter(u => u.team === 1)) await remove(u.id);
    await deploy("aatrox", 0, 380, 820);
    await deploy("training_dummy", 1, 455, 820);
    await until(() => hits().length);
    const hitTick = window.frame.tick;
    await remove(hits()[0].fact.data.target);
    await advanceTo(hitTick + 58);
    check(sword().visual.swordDrawnUntil === hitTick + 60, "fold clock drifted after the last hit");
    await selectSword();
    const controlTick = window.frame.tick;
    await edit({ action: "control", kind: "silence" });
    await step();
    check(sword().visual.swordDrawnUntil === controlTick + 60, "silence did not reset the clock");
    await advanceTo(controlTick + 30);
    const beforeDamage = sword().hp;
    // Corrosion reapplies a slow every tick, so it cannot isolate a single hit.
    await deploy("severing_bolt", 1, sword().x, sword().y);
    await until(() => sword().hp < beforeDamage);
    const damageTick = window.frame.tick;
    check(sword().visual.swordDrawnUntil === damageTick + 60, "contact did not extend held stance");
    await step();
    check(sword().visual.swordDrawnUntil === damageTick + 60, "incoming damage did not reset the clock");
    await until(() => pose().clip === "Idle_in_sheath", 220);
    const foldEnd = sword().visual.swordFold[1];
    const hpInFold = sword().hp;
    await deploy("corrosion", 1, sword().x, sword().y);
    await until(() => sword().hp < hpInFold);
    check(sword().movementRate < 1000, "expected continuing slow during fold");
    await step();
    check(pose().clip === "Idle_in_sheath" && sword().visual.swordFold[1] === foldEnd, "incoming damage interrupted the fold");
    await advanceTo(foldEnd);
    const hpOnBack = sword().hp;
    await advanceTo(foldEnd + 15);
    check(sword().hp < hpOnBack, "expected damage after the fold completed");
    check(pose().clip === "Aatrox_Idle1_anm" && !sword().visual.swordDraw, "damage drew a fully sheathed sword");
    summary.combatClock = { hitTick, controlTick, damageTick, foldEnd };

    return summary;
  });
  console.log(JSON.stringify(results, null, 2));
  assert.deepEqual(errors, []);
} finally {
  await browser.close();
}
