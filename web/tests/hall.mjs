import assert from "node:assert/strict";
import { chromium } from "playwright-core";

const baseURL = process.env.LOBBY_URL ?? "http://127.0.0.1:4317";
const browser = await chromium.launch({ channel: "chrome" });

async function checkHall(width, height, mobile) {
  const page = await browser.newPage({
    baseURL,
    viewport: { width, height },
    isMobile: mobile,
    hasTouch: mobile,
  });
  await page.context().addCookies([{ name: "clash_account", value: "guest", url: baseURL }]);
  await page.addInitScript(() => {
    const key = "clashlegends.guest.v1";
    if (!localStorage.getItem(key)) localStorage.setItem(key, JSON.stringify({
      slot0: { name: "卡组 1", deck: {
        cards: ["garen", "freeze", "xin", "tombstone", "ashe", "mirror", "teemo", "gnar"],
        skills: { garen: "garen.decisive-strike" },
      } },
    }));
  });
  const errors = [];
  page.on("pageerror", (e) => errors.push(e.message));
  page.setDefaultTimeout(15000);
  const activate = (el) => (mobile ? el.tap() : el.click());
  const focused = (el) => el.evaluate((node) => node === document.activeElement);
  const button = (name) => page.getByRole("button", { name });
  const link = (name) => page.getByRole("link", { name });
  const hall = page.getByRole("heading", { name: "对战大厅" });
  const dialog = page.getByRole("dialog");
  const decks = page.getByRole("group", { name: "切换卡组" });
  const slot = (n) => decks.getByRole("button", { name: "卡组 " + n, exact: true });
  async function checkSlot(n) {
    await page.getByRole("heading", { name: "卡组 " + n, exact: true }).waitFor();
    assert.equal(await slot(n).getAttribute("aria-pressed"), "true");
    assert.equal(await decks.getByRole("button", { pressed: true }).count(), 1);
  }
  async function checkWidth() {
    const scroll = await page.evaluate(() => document.documentElement.scrollWidth);
    assert.ok(scroll <= width + 1, `Content extends to ${scroll}px at ${width}px`);
  }
  async function checkDialog() {
    await dialog.waitFor();
    const box = await dialog.evaluate((el) => {
      const { left, right, top, bottom } = el.getBoundingClientRect();
      return { left, right, top, bottom, overflow: el.scrollWidth - el.clientWidth };
    });
    assert.ok(
      box.overflow <= 1 &&
        box.left >= -1 &&
        box.right <= width + 1 &&
        box.top >= -1 &&
        box.bottom <= height + 1,
      `Dialog exceeds ${width} × ${height}: ${JSON.stringify(box)}`,
    );
  }

  await page.goto("/play/");
  await hall.waitFor();
  await checkWidth();
  for (const entry of [
    link("我的卡组"),
    button("游戏设置"),
    button("玩家资料"),
    button("进入全屏"),
    button("创建房间"),
    button("创建组队房"),
  ]) {
    assert.ok(await entry.isVisible(), entry.toString());
  }

  const ai = button("对战电脑玩家");
  await activate(ai);
  await checkDialog();
  const map = dialog.getByRole("combobox", { name: "对战地图" });
  await activate(map);
  const dock = dialog.getByRole("option", { name: "退潮船坞" });
  await dock.waitFor();
  await checkDialog();
  if (mobile) {
    await dock.tap();
  } else {
    await page.keyboard.press("Escape");
    assert.equal(await map.getAttribute("aria-expanded"), "false");
    assert.ok(await focused(map));
    await page.keyboard.press("End");
    await page.keyboard.press("Enter");
  }
  assert.match(await map.innerText(), /退潮船坞/);
  assert.ok(await focused(map));
  await checkDialog();
  if (mobile) await dialog.getByRole("button", { name: "关闭", exact: true }).tap();
  else await page.keyboard.press("Escape");
  await dialog.waitFor({ state: "hidden" });
  if (!mobile) assert.ok(await focused(ai));

  await activate(button("输入邀请码"));
  const code = dialog.getByRole("textbox", { name: "房间邀请码" });
  await code.fill("abc");
  await activate(dialog.getByRole("button", { name: "加入房间" }));
  await dialog.getByRole("alert").waitFor();
  await checkDialog();
  await activate(dialog.getByRole("button", { name: "关闭", exact: true }));
  await dialog.waitFor({ state: "hidden" });
  assert.equal(await page.getByRole("alert").count(), 0, "Closing invite should clear its error");

  if (width === 320) {
    await button("游戏设置").tap();
    await checkDialog();
    const recording = dialog.getByRole("combobox", { name: "开局自动录制" });
    await recording.tap();
    await checkDialog();
    await dialog.getByRole("option", { name: "回放和视频" }).tap();
    assert.ok(await focused(recording));
    await dialog.getByRole("button", { name: "完成", exact: true }).tap();
    await dialog.waitFor({ state: "hidden" });
  }

  await checkSlot(1);
  assert.equal(await decks.getByRole("button").count(), 4);
  const deck = page.getByRole("region", { name: "备战卡组" });
  const card = deck.getByRole("button", { name: /^主动槽 1 ·/ });
  // On a short phone the card is below the fold. A modal must stay centered
  // in the viewport even when opened after scrolling down to the deck.
  if (mobile) await card.evaluate((el) => el.scrollIntoView({ block: "center" }));
  if (mobile) await card.tap();
  else await card.press("Enter");
  await checkDialog();
  if (mobile) await dialog.getByRole("button", { name: "返回大厅" }).tap();
  else await page.keyboard.press("Escape");
  await dialog.waitFor({ state: "hidden" });
  assert.ok(await focused(card), "Card details should restore focus to the inspected slot");

  const skill = deck.locator(".slot-skill").first();
  assert.equal(await deck.locator(".slot-skill").count(), 2);
  const round = locator => locator.evaluate(el => {
    const rect = el.getBoundingClientRect();
    return Math.abs(rect.width - rect.height) < 1 && getComputedStyle(el).borderRadius === "50%";
  });
  assert.ok(await round(skill.locator("img")));
  assert.equal(await skill.locator("img").getAttribute("src"), "/play/media/battle/garen_0.webp");
  await activate(skill);
  await checkDialog();
  const judgment = dialog.getByRole("button", { name: /^审判/ });
  assert.ok(await round(judgment.locator("img")));
  assert.equal(await judgment.getAttribute("aria-pressed"), "false");
  if (mobile) await judgment.tap();
  else await judgment.press("Enter");
  await dialog.waitFor({ state: "hidden" });
  assert.ok(await focused(skill));
  await page.reload();
  await hall.waitFor();
  assert.equal(await skill.locator("img").getAttribute("src"), "/play/media/battle/garen_1.webp");
  await activate(deck.locator(".slot-skill").last());
  await checkDialog();
  assert.equal(await dialog.getByRole("button", {pressed: true, name: /^强化冰冻/}).count(), 1);
  await activate(dialog.getByRole("button", { name: "关闭", exact: true }));

  if (mobile) await slot(4).tap();
  else await slot(4).press("Enter");
  await checkSlot(4);
  assert.equal(await deck.locator(".slot-skill").count(), 0);
  assert.equal(await deck.getByRole("link", { name: /添加卡牌$/ }).count(), 8);
  await checkWidth();
  await activate(link("管理卡组"));
  assert.equal(await page.getByLabel("卡组名称").inputValue(), "卡组 4");
  assert.equal(await page.getByRole("button", { name: /空位$/ }).count(), 8);
  // Hold the entry pose so fast machines cannot miss a transient scrollbar.
  const pause = await page.addStyleTag({ content: ".hall-slot { animation-play-state: paused; }" });
  await activate(link("返回大厅"));
  await hall.waitFor();
  await checkSlot(4);
  const overflow = await page.locator(".hall").evaluate((el) => {
    const root = document.documentElement;
    const bottom = el.getBoundingClientRect().bottom + window.scrollY;
    return root.scrollHeight - Math.max(root.clientHeight, Math.ceil(bottom));
  });
  assert.ok(overflow <= 0, `Hall entry adds ${overflow}px of scroll at ${width} × ${height}`);
  await pause.evaluate((style) => style.remove());
  await activate(slot(1));
  await checkSlot(1);

  await activate(link("我的录制"));
  await page.getByRole("heading", { name: "我的录制" }).waitFor();
  await checkWidth();
  await page.emulateMedia({ reducedMotion: "reduce" });
  await activate(link("返回大厅"));
  await hall.waitFor();
  await checkWidth();
  const loops = await page.evaluate(() =>
    document
      .getAnimations()
      .filter((a) => a.playState === "running" && a.effect.getTiming().iterations === Infinity)
      .map((a) => a.animationName ?? a.id),
  );
  assert.deepEqual(loops, [], "Reduced motion should stop ambient animations");
  assert.deepEqual(errors, []);
  await page.close();
  console.log(`Hall ${width} × ${height} ${mobile ? "touch" : "keyboard and mouse"} passed`);
}

try {
  await checkHall(1280, 800, false);
  await checkHall(390, 844, true);
  await checkHall(320, 568, true);
} finally {
  await browser.close();
}
