#!/usr/bin/env node
// What does each dungeon room need?
//
//   node solver/grade-room.js [--force] [name ...]
//
// solve-module.js answers with a rung, one point on a fixed item order. A branching dungeon wants
// the trade-offs instead ("jump 4, or jump 1 with double jump"), so this measures, for each Speed
// tier and each way of spending hearts or ammo, the lowest Jump that gets through and how long it
// takes.
//
// Every room is entered from a STANDSTILL in its doorway. Anyone who reached the doorway can stand
// in it, so a requirement measured this way holds whatever room came before, and the requirements
// along a path can simply be combined. A run-up from next door can only make a room easier than
// its grade, which is the safe direction. Same for a beamed or truncated "no".

const fs = require('fs');
const os = require('os');
const path = require('path');
const { spawn } = require('child_process');
const { CELL, roomHash, loadRooms } = require('../mapeditor/dungeon/cell.js');
const MapFormat = require('../mapkit/mapformat.js');

const SPEEDS = [1, 2, 3, 4, 6, 8, 10];
const PLAIN = [{ hearts: 1, ammo: 0 }];
const ARMS = [...PLAIN, { hearts: 2, ammo: 0 }, { hearts: 3, ammo: 0 }, { hearts: 1, ammo: 1 }, { hearts: 1, ammo: 2 }];
const MAX_FRAMES = 900;
const JOBS = 2;

function arena(room) {
  const { w, h, wall, slab, pitchX, pitchY, shaftX, shaftW, door } = CELL;
  const plat = (x, y, pw, ph) => ({ kind: 'plat', x, y, w: pw, h: ph });
  const far = 9000;
  const objects = [
    ...room.objects,
    { kind: 'sprt', x: room.start.x, y: room.start.y - 1, w: 0, h: 0, xx: 1 },
    { kind: 'coin', ...room.goal, w: 0, h: 0 },
    { kind: 'colGun', x: far, y: far, w: 0, h: 0 },
    { kind: 'door', x: far, y: far, w: 10, h: 10, trigger: 'never' },
    { kind: 'bossGate', x: far, y: far, w: 10, h: 10 },
    { kind: 'bossRange', x: far, y: far, w: 10, h: 10 },
  ];

  if (room.type === 'gate') {
    for (const x of [-wall, w]) objects.push(plat(x, 0, wall, slab), plat(x, -h, wall, h - door));
    objects.push(plat(-2 * wall, -h, wall, h + slab), plat(pitchX, -h, wall, h + slab));
    objects.push(plat(-wall, -h - slab, pitchX + wall, slab));
    return objects;
  }

  objects.push(plat(0, 0, w, slab));
  const top = room.type === 'climb' ? -pitchY - h : -h;
  objects.push(plat(-wall, top, wall, slab - top), plat(w, top, wall, slab - top), plat(0, top - slab, w, slab));
  if (room.type === 'climb') {
    objects.push(plat(0, -pitchY, shaftX, slab), plat(shaftX + shaftW, -pitchY, w - shaftX - shaftW, slab));
  }
  return objects;
}

/** In a child process: fastsim binds to one map for the life of the process. */
function measure(room) {
  const F = require('./fastsim');
  const SETTINGS = require('./settings');
  const touchy = room.hazards || room.objects.some((o) => o.kind === 'spike');
  const found = [];

  for (const arm of touchy ? ARMS : PLAIN) {
    for (const doubleJump of [false, true]) {
      let best = 10; // more Speed never needs more Jump, so each tier starts from the last answer
      for (const speed of SPEEDS) {
        const frames = (jump) => F.search({
          ...SETTINGS, hashBits: 21, maxFrames: MAX_FRAMES, spdTier: speed, jmpTier: jump, doubleJump,
          energyTier: arm.hearts, ammoTier: arm.ammo,
        }).coinFrame[0];
        let at = frames(best);
        if (at < 0) continue;
        let lo = 0, hi = best;
        while (lo < hi) {
          const mid = (lo + hi) >> 1;
          const f = frames(mid);
          if (f >= 0) { hi = mid; at = f; } else lo = mid + 1;
        }
        best = hi;
        found.push({ speed, jump: hi, doubleJump: +doubleJump, hearts: arm.hearts, ammo: arm.ammo, frames: at });
      }
    }
  }

  // Drop an answer another one beats outright, so a room with no use for hearts does not list them.
  const beats = (a, b) => a !== b && ['speed', 'jump', 'doubleJump', 'hearts', 'ammo', 'frames'].every((k) => a[k] <= b[k]);
  return found.filter((b, i) => !found.some((a, j) => beats(a, b) && (!beats(b, a) || j < i)));
}

function gradeInChild(room, tmp) {
  const mapPath = path.join(tmp, room.name + '.json');
  fs.writeFileSync(mapPath, JSON.stringify(MapFormat.toGame({ objects: arena(room), yEnd: 5000 })));
  return new Promise((resolve, reject) => {
    const child = spawn(process.execPath, [__filename, '--child', room.file],
      { env: { ...process.env, JU_MAP: mapPath }, stdio: ['ignore', 'pipe', 'inherit'] });
    let out = '';
    child.stdout.on('data', (d) => { out += d; });
    child.on('close', (code) => (code ? reject(new Error(`${room.name}: exit ${code}`)) : resolve(JSON.parse(out))));
  });
}

async function main() {
  const argv = process.argv.slice(2);
  if (argv[0] === '--child') {
    process.stdout.write(JSON.stringify(measure(JSON.parse(fs.readFileSync(argv[1], 'utf8')))));
    return;
  }

  const names = new Set(argv.filter((a) => !a.startsWith('--')));
  const queue = loadRooms().filter((r) => (names.size ? names.has(r.name) : true) && (argv.includes('--force') || !r.grade));
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'rooms-'));

  const worker = async () => {
    for (let room = queue.shift(); room; room = queue.shift()) {
      const t0 = Date.now();
      const options = await gradeInChild(room, tmp);
      const { file, ...stored } = room;
      stored.grade = { hash: roomHash(room), options };
      fs.writeFileSync(file, JSON.stringify(stored, null, 1) + '\n');
      const at = (o) => `s${o.speed}j${o.jump}${o.doubleJump ? '+dj' : ''}${o.hearts > 1 ? ' h' + o.hearts : ''}${o.ammo ? ' a' + o.ammo : ''}`;
      const slowest = new Map();
      for (const o of options) {
        const k = `${o.jump}/${o.doubleJump}/${o.hearts}/${o.ammo}`;
        if (!slowest.has(k)) slowest.set(k, at(o));
      }
      console.log(`${room.name.padEnd(22)} ${((Date.now() - t0) / 1000).toFixed(0)}s  ${[...slowest.values()].join(' | ') || 'IMPASSABLE'}`);
    }
  };
  try {
    await Promise.all(Array.from({ length: JOBS }, worker));
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
}

main();
