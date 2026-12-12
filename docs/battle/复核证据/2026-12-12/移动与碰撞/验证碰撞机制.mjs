// Run the same solver as the offline page, without loading the UI.
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { runInNewContext } from 'node:vm';

const html = readFileSync(new URL('./持续推挤实验.html', import.meta.url), 'utf8');
const source = html.split('<script>')[1].split('const $=')[0];
const { setup, step, beginChange, stats, entries } = runInNewContext(
  source + '\n({setup,step,beginChange,stats,entries})',
);
const near = (a, b) => assert(Math.abs(a - b) < 1e-4, a + ' ≠ ' + b);
const positions = s => s.b.map(a => [a.x, a.y, a.r]);
function resolve(s) {
  const frames = [];
  for (let i = 0; i < 24; i++) {
    step(s);
    frames.push(positions(s));
  }
  assert(!s.transition);
  return frames;
}

// Same contact conditions produce the same entire trajectory, regardless of source.
for (const fixed of [false, true]) {
  const reference = resolve(setup('spawn', 56, 0, '人群部署', fixed));
  for (const source of Object.keys(entries)) {
    const s = setup('spawn', 56, 0, source, fixed);
    assert.deepEqual(resolve(s), reference);
    const a = s.b.at(-1);
    near(a.r, 24);
    near(Math.hypot(a.x, a.y), fixed ? 0 : 10.77289);
    assert.equal(stats(s)[2], 0);
  }
}
const wall = setup('wall');
resolve(wall);
near(wall.b[0].x, 15.6);
near(wall.b[2].x, 67.2);
const settled = wall.b.map(a => a.x);
for (const patch of [{ r: 12 }, { layer: 1 }, { phase: true }, { present: false }]) {
  beginChange(wall, [[0, patch]]);
  resolve(wall);
  wall.b.forEach((a, i) => near(a.x, settled[i]));
}
const push = setup('push');
for (let i = 0; i < 20; i++) step(push);
near(push.b[0].x, 47.2);
for (const [scene, offset, assisted, expected] of [
  ['push', 12, false, 82], ['push', 12, true, 58], ['cross', 0, true, 11],
]) {
  const s = setup(scene, 56, offset);
  for (let i = 1; i <= expected; i++) {
    step(s, assisted);
    const [a, b] = s.b;
    const passed = scene === 'cross' ? a.x > b.x : b.x > a.x;
    assert.equal(passed, i === expected);
  }
}
const crowd = setup('tower');
for (let i = 0; i < 400; i++) {
  step(crowd);
  for (const a of crowd.b) {
    assert(Math.hypot(a.x - 140, a.y - 260) >= 63.5 - 1e-8);
    if (a.y > 588 && a.y < 692) assert(a.x > 92 && a.x < 188);
  }
}
const [reach, back] = stats(crowd);
assert(back > 0 && reach > back);
console.log('通过。四种占位来源的轨迹一致，固定和可推动两种状态均通过。围塔进入射程', reach, '其中在塔后', back);
