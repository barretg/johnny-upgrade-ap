#!/usr/bin/env node
// Generate a compact, branching dungeon.
//
//   node mapeditor/tools/generate-dungeon.js --seed 1
//   node mapeditor/tools/generate-dungeon.js --seed 1 --cols 8 --rows 6 --tries 400 --out <path>
//
// 1. GROW. A growing-tree maze over a grid of cells that share their walls, from a spawn in the
//    middle. The next cell is grown from the newest hub or from a random one: the first makes
//    winding passages, the second makes branches.
// 2. LOCK. Each new passage is open, or is a lock from mapeditor/rooms. A lock may ask only for a
//    few items more than the hub it leaves, so difficulty rises gently along every branch, and
//    locks the dungeon has used least are preferred, so different upgrades open different branches.
// 3. LOOP. Extra openings between neighbours, where they do not undercut a lock.
// 4. JUDGE. Work out what every check needs (dungeon/logic.js), play random item orders against
//    it, and keep the candidate whose upgrades most steadily open something new.
//
// The result is an argument, not a measurement: solver/verify-dungeon.js tests it on the map.

const fs = require('fs');
const path = require('path');
const MapFormat = require('../../mapkit/mapformat.js');
const { _geom } = require('../editor/editor-core.js');
const { CELL, loadRooms } = require('../dungeon/cell.js');
const LOGIC = require('../dungeon/logic.js');

const ROOT = path.resolve(__dirname, '..', '..');
const SIDE = { L: -1, R: 1 };
const opposite = (side) => (side === 'L' ? 'R' : 'L');
const BOSS_W = 3000, BOSS_H = 620;

// mulberry32: a seed has to mean the same map on every machine
function rng(seed) {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = Math.imul(a ^ (a >>> 15), a | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}
const pick = (rand, list) => list[Math.floor(rand() * list.length)];

function pickWeighted(rand, list) {
  let at = rand() * list.reduce((sum, o) => sum + o.weight, 0);
  return list.find((o) => (at -= o.weight) < 0) || list[list.length - 1];
}

// ---------------------------------------------------------------------------
// Grow
// ---------------------------------------------------------------------------
/*
 * A hub is an ordinary room: { c, r, L, R, up, upFrom, need }.
 *
 * L and R say what is at that end of the floor: null, 'door', 'hole' (a drop out) or 'land' (a drop
 * in). A hole would cut a doorway off from the rest of the room and swallow anyone landing on it,
 * so it needs an end of its own; a landing and a doorway share one happily.
 *
 * `need` is a rough single requirement, used only to budget the next lock. logic.js has the real one.
 */
const itemsBeyond = (need, way) =>
  ['speed', 'jump', 'doubleJump'].reduce((n, k) => n + Math.max(0, way[k] - need[k]), 0) +
  (way.hearts - 1) + way.ammo;

function cheapestWay(need, room) {
  let best = null;
  for (const way of room.grade.options) {
    const cost = itemsBeyond(need, way);
    if (!best || cost < best.cost) best = { way, cost };
  }
  return best;
}

const after = (need, way) => ({
  speed: Math.max(need.speed, way.speed), jump: Math.max(need.jump, way.jump),
  doubleJump: Math.max(need.doubleJump, way.doubleJump),
});

function grow(rand, library, { cols, rows }) {
  const grid = new Map(); // 'c,r' -> hub index, or 'gate'
  const hubs = [], edges = [], gates = [];
  const uses = new Map();
  const key = (c, r) => c + ',' + r;
  const isFree = (c, r) => c >= 0 && c < cols && r >= 0 && r < rows && !grid.has(key(c, r));
  const addHub = (c, r, need) => {
    grid.set(key(c, r), hubs.length);
    hubs.push({ c, r, L: null, R: null, up: false, upFrom: false, need });
    return hubs.length - 1;
  };

  const newest = 0.3 + rand() * 0.5;  // winding against branching
  const openness = 0.5 + rand() * 1.5; // how readily a passage is left unlocked
  addHub(Math.floor(cols / 2), Math.floor((rows - 1) / 2), { speed: 1, jump: 0, doubleJump: 0 });

  const choices = (i) => {
    const hub = hubs[i];
    const list = [];
    const budget = 2 + Math.floor(3 * (hubs.length / (cols * rows)));
    const lock = (room, move) => {
      const { way, cost } = cheapestWay(hub.need, room);
      if (cost > budget) return;
      const n = uses.get(room.name) || 0;
      list.push({ ...move, room, way, weight: (cost ? 1 : 0.3) / (1 + 3 * n) });
    };
    for (const side of ['L', 'R']) {
      const d = SIDE[side];
      const doorOk = hub[side] === null || hub[side] === 'land';
      if (doorOk && isFree(hub.c + d, hub.r)) list.push({ kind: 'walk', side, weight: openness });
      if (doorOk && isFree(hub.c + d, hub.r) && isFree(hub.c + 2 * d, hub.r)) {
        for (const room of library.gate) lock(room, { kind: 'gate', side });
      }
      if (hub[side] === null && isFree(hub.c, hub.r + 1)) list.push({ kind: 'drop', side, weight: openness / 2 });
    }
    if (!hub.up && isFree(hub.c, hub.r - 1)) for (const room of library.climb) lock(room, { kind: 'climb', side: null });
    return list;
  };

  const growing = [0];
  while (growing.length) {
    const at = rand() < newest ? growing.length - 1 : Math.floor(rand() * growing.length);
    const from = growing[at];
    const list = choices(from);
    if (!list.length) { growing.splice(at, 1); continue; }

    const move = pickWeighted(rand, list);
    const hub = hubs[from];
    const { kind, side, room } = move;
    const need = room ? after(hub.need, move.way) : hub.need;
    if (room) uses.set(room.name, (uses.get(room.name) || 0) + 1);
    let to;
    if (kind === 'climb') {
      to = addHub(hub.c, hub.r - 1, need);
      hub.up = true;
      hubs[to].upFrom = true;
    } else if (kind === 'drop') {
      to = addHub(hub.c, hub.r + 1, need);
      hub[side] = 'hole';
      hubs[to][side] = 'land';
    } else {
      if (kind === 'gate') {
        grid.set(key(hub.c + SIDE[side], hub.r), 'gate');
        gates.push({ c: hub.c + SIDE[side], r: hub.r, room: room.name, flip: side === 'L' });
      }
      to = addHub(hub.c + SIDE[side] * (kind === 'gate' ? 2 : 1), hub.r, need);
      hub[side] = 'door';
      hubs[to][opposite(side)] = 'door';
    }
    edges.push({ from, to, kind, side, room: room && room.name });
    // a plain opening works from both ends; a lock was only graded in one direction
    if (kind === 'walk') edges.push({ from: to, to: from, kind, side: opposite(side) });
    growing.push(to);
  }

  // Loops: openings between rooms of equal need, and drops back down out of harder ones.
  const sameNeed = (a, b) => Object.keys(a).every((k) => a[k] === b[k]);
  const noHarder = (a, b) => Object.keys(a).every((k) => a[k] <= b[k]);
  for (const [i, hub] of hubs.entries()) {
    const right = grid.get(key(hub.c + 1, hub.r));
    const open = (end) => end === null || end === 'land';
    if (typeof right === 'number' && open(hub.R) && open(hubs[right].L) && sameNeed(hub.need, hubs[right].need)) {
      hub.R = hubs[right].L = 'door';
      edges.push({ from: i, to: right, kind: 'walk', side: 'R' }, { from: right, to: i, kind: 'walk', side: 'L' });
    }
    const below = grid.get(key(hub.c, hub.r + 1));
    if (typeof below !== 'number' || rand() < 0.5 || !noHarder(hubs[below].need, hub.need)) continue;
    const side = ['L', 'R'].find((s) => hub[s] === null && hubs[below][s] !== 'hole');
    if (!side) continue;
    hub[side] = 'hole';
    if (hubs[below][side] === null) hubs[below][side] = 'land';
    edges.push({ from: i, to: below, kind: 'drop', side });
  }
  return { cols, rows, hubs, edges, gates, spawnX: 400 };
}

// ---------------------------------------------------------------------------
// Checks
// ---------------------------------------------------------------------------
/** A coin in every hub and a high one in some; the gun near the start; the boss under the hardest low room. */
function placeChecks(rand, library, dungeon) {
  const { hubs, rows } = dungeon;
  const difficulty = (h) => h.need.speed + h.need.jump + 3 * h.need.doubleJump;
  const bossHubs = hubs.map((h, i) => ({ h, i, side: ['L', 'R'].find((s) => h[s] === null) }))
    .filter((o) => o.h.r === rows - 1 && o.side);
  if (!bossHubs.length || hubs.length < 12) return false;
  const boss = bossHubs.reduce((a, b) => (difficulty(b.h) > difficulty(a.h) ? b : a));
  boss.h[boss.side] = 'hole';
  dungeon.boss = { hub: boss.i, side: boss.side };

  const gunHub = 1 + Math.floor(rand() * 4);
  dungeon.checks = [{ name: 'First Steps', kind: 'coin', hub: 0, at: 550, height: 45 }];
  hubs.forEach((h, i) => {
    const where = `Room ${String.fromCharCode(65 + h.r)}${h.c + 1}`;
    if (i === gunHub) {
      dungeon.checks.push({ name: 'Find the Gun', kind: 'colGun', hub: i, at: 600, height: 60 });
      return;
    }
    dungeon.checks.push({ name: where + ' Coin', kind: 'coin', hub: i, at: i ? 570 : 230, height: 45 });
    if (h.up || rand() < 0.3) return;
    // ledges would be a way up to a high coin, so only rooms without them get one
    const perch = pick(rand, library.perch);
    dungeon.checks.push({ name: where + ' High Coin', kind: 'coin', hub: i, at: 230, height: -perch.goal.y, room: perch.name });
  });
  const drop = boss.side === 'L' ? CELL.holeW / 2 : CELL.w - CELL.holeW / 2;
  dungeon.checks.push({ name: 'Reach the Boss', kind: 'boss', hub: boss.i, at: drop, beyond: 700, ammo: 1 });
  return true;
}

// ---------------------------------------------------------------------------
// Judge
// ---------------------------------------------------------------------------
/** Lower is better: short droughts, few long ones, and enough to do before the first upgrade. */
const score = (s) => s.mean + s.p90 / 4 + s.longest / 2 + Math.max(0, 3 - s.atStart);

function generate({ seed, tries, slack, cols, rows }) {
  const rooms = loadRooms();
  const stale = rooms.filter((r) => !r.grade);
  if (stale.length) throw new Error(`ungraded rooms, run solver/grade-room.js: ${stale.map((r) => r.name).join(', ')}`);
  const passable = rooms.filter((r) => r.grade.options.length);
  const library = { gate: [], climb: [], perch: [] };
  for (const room of passable) library[room.type].push(room);
  const table = LOGIC.roomTable(passable);

  let best = null;
  for (let t = 0; t < tries; t++) {
    const rand = rng(seed * 100003 + t);
    const dungeon = grow(rand, library, { cols, rows });
    if (!placeChecks(rand, library, dungeon)) continue;
    const requirements = LOGIC.solve(dungeon, table, slack);
    if (requirements.some((options) => !options.length)) continue; // something does not fit the clock
    const stats = LOGIC.simulate(requirements, rng(seed), 24);
    if (!best || score(stats) < score(best.stats)) best = { dungeon, requirements, stats };
  }
  if (!best) throw new Error('no candidate fits the clock: try a smaller grid or more --tries');
  best.stats = LOGIC.simulate(best.requirements, rng(seed), 1000);
  best.rooms = new Map(passable.map((r) => [r.name, r]));
  return best;
}

// ---------------------------------------------------------------------------
// Build
// ---------------------------------------------------------------------------
const plat = (x, y, w, h, extra) => ({ kind: 'plat', x, y, w, h, ...extra });

/** Join solid rects that share a full edge. The game tests every platform every frame. */
function mergeSolids(objects) {
  const solids = objects.filter((o) => o.kind === 'plat' && !o.semi);
  const rest = objects.filter((o) => o.kind !== 'plat' || o.semi);
  const sweep = (list, along, size, across, depth) => {
    const open = new Map();
    const out = [];
    for (const o of [...list].sort((a, b) => a[along] - b[along])) {
      const k = `${o[across]}:${o[depth]}:${o[along]}`;
      const before = open.get(k);
      const rect = before || { ...o };
      if (before) { open.delete(k); rect[size] += o[size]; } else out.push(rect);
      open.set(`${o[across]}:${o[depth]}:${rect[along] + rect[size]}`, rect);
    }
    return out;
  };
  return [...sweep(sweep(solids, 'x', 'w', 'y', 'h'), 'y', 'h', 'x', 'w'), ...rest];
}

/** A room's objects at a cell, mirrored when the maze runs through it right to left. */
function stamp(room, x, y, flip) {
  return room.objects.map((o) => {
    const at = { ...o, x: x + (flip ? CELL.w - o.x - o.w : o.x), y: y + o.y };
    if (o.kind !== 'ene') return at;
    at.xmin = x + (flip ? CELL.w - o.xmax : o.xmin);
    at.xmax = x + (flip ? CELL.w - o.xmin : o.xmax);
    at.ymin = y + o.ymin;
    at.ymax = y + o.ymax;
    if (flip) at.xx = -o.xx;
    return at;
  });
}

function buildObjects(dungeon, rooms) {
  const { cols, rows, hubs, gates, edges, checks, boss } = dungeon;
  const { w, h, wall, slab, pitchX, pitchY, door, shaftX, shaftW, holeW } = CELL;
  const out = [];
  const used = new Map();
  const key = (c, r) => c + ',' + r;
  hubs.forEach((hub) => used.set(key(hub.c, hub.r), hub));
  gates.forEach((gate) => used.set(key(gate.c, gate.r), gate));

  // floors, rooms, and solid rock wherever the maze did not go
  for (let r = 0; r < rows; r++) {
    for (let c = 0; c < cols; c++) {
      const x = c * pitchX, y = r * pitchY;
      const cell = used.get(key(c, r));
      if (!cell) { out.push(plat(x, y - h, w, h), plat(x, y, w, slab)); continue; }
      if (cell.room) { out.push(...stamp(rooms.get(cell.room), x, y, cell.flip)); continue; }
      const from = cell.L === 'hole' ? holeW : 0;
      const to = cell.R === 'hole' ? w - holeW : w;
      if (!cell.upFrom) { out.push(plat(x + from, y, to - from, slab)); continue; }
      out.push(plat(x + from, y, shaftX - from, slab), plat(x + shaftX + shaftW, y, to - shaftX - shaftW, slab));
    }
  }

  // walls between columns; an open passage is sometimes no wall at all, so rooms run together
  const halls = new Set(), doors = new Set();
  for (const e of edges) {
    if (e.kind !== 'walk' && e.kind !== 'gate') continue;
    const { c, r } = hubs[e.from];
    const first = e.side === 'R' ? c : c - 1;
    doors.add(key(first, r));
    if (e.kind === 'gate') doors.add(key(first + SIDE[e.side], r));
    else if ((first + r) % 2 === 0) halls.add(key(first, r));
  }
  for (let r = 0; r < rows; r++) {
    for (let c = -1; c < cols; c++) {
      const x = c * pitchX + w, y = r * pitchY;
      out.push(plat(x, y, wall, slab));
      if (halls.has(key(c, r))) continue;
      const height = doors.has(key(c, r)) ? h - door : h;
      out.push(plat(x, y - h, wall, height));
    }
  }
  out.push(plat(-wall, -pitchY, cols * pitchX + wall, slab));

  for (const e of edges) {
    if (e.kind !== 'climb') continue;
    out.push(...stamp(rooms.get(e.room), hubs[e.from].c * pitchX, hubs[e.from].r * pitchY, false));
  }

  // the boss room runs right, under the maze, from below its drop
  const bx = hubs[boss.hub].c * pitchX + (boss.side === 'L' ? 0 : w - holeW);
  const by = (rows - 1) * pitchY + slab + BOSS_H;
  const right = bx + BOSS_W;
  out.push(plat(bx - wall, by, BOSS_W + 2 * wall, slab), plat(bx - wall, by - BOSS_H, wall, BOSS_H),
    plat(right, by - BOSS_H, wall, BOSS_H));
  const mazeRight = (cols - 1) * pitchX + w + wall;
  if (right + wall > mazeRight) out.push(plat(mazeRight, by - BOSS_H - slab, right + wall - mazeRight, slab));
  out.push({ kind: 'bossGate', x: bx + 700, y: by - 400, w: 200, h: 400 });
  out.push({ kind: 'door', x: bx + 1000, y: by - 500, w: 100, h: 500, trigger: 'boss', closeTo: by - 500 });
  out.push({ kind: 'bossRange', x: bx + 1250, y: by - 900, w: 1600, h: 900 });

  const spawn = hubs[0];
  out.push({ kind: 'sprt', x: spawn.c * pitchX + dungeon.spawnX, y: spawn.r * pitchY - 1, w: 0, h: 0, xx: 1 });
  for (const c of checks) {
    if (c.kind === 'boss') continue;
    const hub = hubs[c.hub];
    c.x = hub.c * pitchX + c.at;
    c.y = hub.r * pitchY - c.height;
    out.push({ kind: c.kind, x: c.x, y: c.y, w: 0, h: 0 });
  }

  const pad = 300;
  out.push({ kind: 'area', x: -wall - pad, y: -pitchY - pad, w: Math.max(mazeRight, right) + 2 * wall + 2 * pad,
    h: by + slab + pitchY + 2 * pad, xx: 400, yy: 300, xmin: 0, xmax: 0, ymin: 0, ymax: 0 });
  const objects = mergeSolids(out);
  return { objects: objects.concat(_geom.autotileSpikes(objects, _geom.SPIKE_TILE)), yEnd: by + 600 };
}

/** S spawn, o hub, = lock, # rock; - is a way sideways, v a drop, ^ a climb up from this room. */
function sketch({ cols, rows, hubs, gates, edges }) {
  const cells = Array.from({ length: rows }, () => Array.from({ length: cols }, () => ' ## '));
  hubs.forEach((h, i) => {
    const down = h.L === 'hole' || h.R === 'hole';
    cells[h.r][h.c] = (h.L === 'door' ? '-' : ' ') + (i ? 'o' : 'S') + (h.up ? '^' : down ? 'v' : ' ') + (h.R === 'door' ? '-' : ' ');
  });
  gates.forEach((g) => { cells[g.r][g.c] = '-==-'; });
  return cells.map((row) => '  ' + row.join('')).join('\n');
}

function parseArgs(argv) {
  const a = {};
  for (let i = 0; i < argv.length; i += 2) {
    if (!argv[i].startsWith('--') || argv[i + 1] === undefined) throw new Error(`expected --name value, got ${argv[i]}`);
    a[argv[i].slice(2)] = argv[i + 1];
  }
  return a;
}

function main() {
  const a = parseArgs(process.argv.slice(2));
  const opts = { seed: Number(a.seed || 1), tries: Number(a.tries || 400), slack: Number(a.slack || 1.6),
                 cols: Number(a.cols || 8), rows: Number(a.rows || 6) };
  const { dungeon, requirements, stats, rooms } = generate(opts);
  const { objects, yEnd } = buildObjects(dungeon, rooms);
  const id = `dungeon-${opts.seed}`;
  const outPath = path.resolve(ROOT, a.out || `mapeditor/maps/${id}.json`);
  const generatedBy = 'mapeditor/tools/generate-dungeon.js';
  const map = MapFormat.toGame({ meta: { id, name: `Dungeon ${opts.seed}`, generatedBy, ...opts }, objects, yEnd });
  const checks = dungeon.checks.map(({ name, kind, x, y }, i) => ({ name, kind, x, y, requires: requirements[i] }));
  fs.writeFileSync(outPath, JSON.stringify(map, null, 1) + '\n');
  fs.writeFileSync(outPath.replace(/\.json$/, '.logic.json'),
    JSON.stringify({ map: id, generatedBy, ...opts, checks }, null, 1) + '\n');

  console.log(sketch(dungeon));
  console.log(`\n${dungeon.hubs.length} rooms, ${dungeon.gates.length} lock rooms, ${checks.length} checks, ${map.plats.length} platforms`);
  console.log(`open at the start: ${stats.atStart}`);
  console.log(`upgrades per new check: mean ${stats.mean.toFixed(2)}, 90% within ${stats.p90}, longest wait in a run ${stats.longest.toFixed(1)}`);
  console.log('in logic after 0, 10, 20... upgrades: ' +
    [stats.atStart, ...stats.opened.filter((_, n) => n % 10 === 9)].map((n) => n.toFixed(0)).join(' '));
  console.log(`\nwrote ${path.relative(ROOT, outPath)}`);
}

if (require.main === module) main();

module.exports = { generate, buildObjects };
