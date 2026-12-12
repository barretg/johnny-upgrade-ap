// The dungeon generator's claims that can be checked without simulating anything.
//
//   node mapeditor/tools/test-dungeon.js
//
// Whether the requirements are TRUE of the built map is solver/verify-dungeon.js's job.

const path = require('path');
const { execFileSync } = require('child_process');
const fs = require('fs');
const os = require('os');
const { CELL, loadRooms } = require('../dungeon/cell.js');
const LOGIC = require('../dungeon/logic.js');

let fail = 0;
const ok = (c, m, extra) => {
  if (!c) fail++;
  console.log(c ? 'ok  ' : 'FAIL', m, c || extra === undefined ? '' : `[${extra}]`);
};

const rooms = loadRooms();
for (const r of rooms) ok(r.grade && r.grade.options.length, `${r.name} is graded and passable`);

// --- logic on a hand-made dungeon whose answer is known
const table = LOGIC.roomTable([
  { name: 'heart', grade: { options: [{ speed: 1, jump: 0, doubleJump: 0, hearts: 2, ammo: 0, frames: 10 }] } },
  { name: 'shot', grade: { options: [{ speed: 1, jump: 3, doubleJump: 0, hearts: 1, ammo: 1, frames: 10 }] } },
]);
const edge = (from, to, room) => ({ from, to, kind: 'gate', side: 'R', room });
const [both] = LOGIC.solve({
  spawnX: 400, hubs: [{}, {}, {}, {}, {}], checks: [{ hub: 4, at: 400 }],
  edges: [edge(0, 1, 'heart'), edge(1, 2, 'heart'), edge(2, 3, 'shot'), edge(3, 4, 'shot')],
}, table, 1);
ok(both.every((o) => o.hearts === 3), 'hearts spent in two rooms add up', JSON.stringify(both));
ok(both.every((o) => o.ammo === 2 && o.gun === 1), 'ammo adds up and needs the gun');
ok(both.every((o) => o.jump === 3), 'jump is the highest asked for, not the sum');
ok(both.some((o) => both.some((p) => p.speed > o.speed && p.time < o.time)), 'more speed needs less time');

// --- a generated dungeon
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'dungeon-'));
const build = (name) => {
  const out = path.join(tmp, name + '.json');
  execFileSync(process.execPath, [path.join(__dirname, 'generate-dungeon.js'), '--seed', '5', '--tries', '40', '--out', out]);
  return [out, out.replace('.json', '.logic.json')].map((f) => fs.readFileSync(f, 'utf8'));
};
try {
  const [mapText, logicText] = build('a');
  const again = build('b');
  ok(mapText === again[0] && logicText === again[1], 'the same seed gives the same dungeon');

  const map = JSON.parse(mapText);
  const { checks } = JSON.parse(logicText);
  ok(new Set(checks.map((c) => c.name)).size === checks.length, 'check names are unique');
  ok(checks.every((c) => c.requires.length), 'every check can be reached within the clock');
  ok(checks.filter((c) => c.kind === 'coin').length === map.coins.length, 'every coin is a check');
  const open = checks.filter((c) => c.requires.some((o) => LOGIC.covers(o, LOGIC.START, LOGIC.STATS)));
  ok(open.length >= 2, 'there is something to do with nothing collected', open.length);

  const inSolid = (x, y) => map.plats.some((p) => !p.semi && x > p.x && x < p.right && y > p.y && y < p.bottom);
  ok(!map.coins.some((c) => inSolid(c.x, c.y)), 'no coin is buried');
  ok(!inSolid(map.sprt.x, map.sprt.y - 45), 'the spawn is in the open');
  const wide = Math.max(...map.plats.map((p) => p.right)) - Math.min(...map.plats.map((p) => p.x));
  ok(wide <= 8 * CELL.pitchX + 3200, 'the dungeon is compact', wide);
} finally {
  fs.rmSync(tmp, { recursive: true, force: true });
}

console.log(fail ? `\n${fail} FAILED` : '\nall passed');
process.exitCode = fail ? 1 : 0;
