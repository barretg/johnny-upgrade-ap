#!/usr/bin/env node
// Writes the dungeon's lock rooms to mapeditor/rooms/.
//
//   node mapeditor/tools/build-rooms.js && node solver/grade-room.js
//
// Every room fills one maze cell: 800 x 400 of air, floor top at y = 0, up is negative, and a
// 100px slab underneath that a pit can be cut into. `from` says which vanilla objects a room was
// lifted from (indices into solver/data/maps.js), so the original can be looked at.
//
// Rewriting a room whose geometry did not change keeps its grade.

const fs = require('fs');
const path = require('path');
const { CELL, ROOM_DIR } = require('../dungeon/cell.js');

const W = CELL.w, SLAB = CELL.slab;
const plat = (x, y, w, h, extra) => ({ kind: 'plat', x, y, w, h, ...extra });
const spike = (x, y, w, h) => ({ kind: 'spike', x, y, w, h });
const floor = () => plat(0, 0, W, SLAB);
const ceiling = (height, x = 0, w = W) => plat(x, -CELL.h, w, CELL.h - height);
const robot = (x, xmin = x, xmax = x, xx = 0) =>
  ({ kind: 'ene', x, y: 1, w: 0, h: 0, typ: 'robot', xx, yy: 0, xmin, xmax, ymin: -20, ymax: 20 });
const laser = (x, ctCurr) =>
  ({ kind: 'laser', x, y: -90, w: 0, h: 0, ctMax: 100, ctSwitch: 60, ctCurr, horizontal: 0, length: 180 });

// A spike pit: 60 deep like vanilla's (plat 0 to plat 5), so a spare heart may buy a way out.
const pit = (x, w) => [
  plat(0, 0, x, SLAB), plat(x + w, 0, W - x - w, SLAB), plat(x, 60, w, SLAB - 60), spike(x, 30, w, 30),
];

const GATES = [
  { name: 'step-low', objects: [floor(), plat(350, -75, 100, 75)] },
  { name: 'step-mid', objects: [floor(), plat(350, -105, 100, 105)] },
  { name: 'step-high', objects: [floor(), plat(350, -160, 100, 160)] },
  { name: 'step-tower', objects: [floor(), plat(350, -240, 100, 240)] },
  { name: 'pit-short', from: 'ground gap 0 to 5, narrowed', objects: pit(310, 180) },
  { name: 'vanilla-spike-pit', from: 'plats 0, 4, 5 and spike 0', objects: pit(235, 330) },
  { name: 'pit-wide', from: 'gap-wide, compacted', objects: pit(180, 440) },
  { name: 'vanilla-spike-steps', from: 'plat 2 and spikes 1, 2',
    objects: [floor(), spike(230, -30, 60, 30), spike(320, -70, 60, 70), plat(390, -120, 160, 120)] },
  { name: 'vanilla-spike-trio', from: 'plat 16 and spikes 5, 6, 7',
    objects: [floor(), spike(250, -30, 60, 30), spike(330, -50, 60, 50), spike(410, -60, 60, 60)] },
  { name: 'vanilla-pillars', from: 'plats 22 to 25',
    objects: [...pit(150, 500), plat(230, -60, 100, 100), plat(470, -120, 100, 100)] },
  { name: 'vanilla-laser-hall', from: 'plat 20 and lasers 1, 2, 3', hazards: true,
    objects: [floor(), ceiling(180), laser(170, 100), laser(400, 50), laser(630, 100)] },
  { name: 'vanilla-robot-patrol', from: 'plat 16 and ene 2', hazards: true,
    objects: [floor(), ceiling(260), robot(400, 230, 570, 4.8)] },
  { name: 'vanilla-saw-run', from: 'plat 7 and ene 1', hazards: true,
    objects: [floor(), { kind: 'ene', x: 400, y: 0, w: 0, h: 0, typ: 'saw', xx: 6.4, yy: 0,
      xmin: 220, xmax: 580, ymin: -20, ymax: 20 }] },
  { name: 'robot-tunnel', from: 'robot-single, compacted', hazards: true,
    objects: [floor(), ceiling(100), robot(450)] },
  { name: 'robot-tunnel-pair', from: 'robot-pair, compacted', hazards: true,
    objects: [floor(), ceiling(100), robot(350), robot(600)] },
  { name: 'spike-tunnel', from: 'spike-corridor, compacted', hazards: true,
    objects: [floor(), ceiling(100), spike(380, -60, 60, 60)] },
].map((r) => ({ type: 'gate', start: { x: -50, y: 0 }, goal: { x: W + 50, y: -45 }, ...r }));

// Ledges up the middle of a room and through its ceiling. More ledges means shorter hops.
const CLIMBS = [6, 5, 4, 3, 2, 1].map((n) => {
  const hop = CELL.pitchY / (n + 1);
  const objects = [];
  for (let i = 1; i <= n + 1; i++) {
    objects.push(plat(CELL.shaftX, Math.round(-hop * i), CELL.shaftW, 20, { semi: 1 }));
  }
  return { name: `climb-${Math.round(hop)}`, type: 'climb', objects,
           start: { x: 250, y: 0 }, goal: { x: 600, y: -CELL.pitchY - 45 } };
});

// A coin hung high enough that reaching it is its own small lock.
const PERCHES = [200, 235, 270, 320].map((height) => ({
  name: `high-coin-${height}`, type: 'perch', objects: [], start: { x: 200, y: 0 }, goal: { x: 200, y: -height },
}));

function main() {
  fs.mkdirSync(ROOM_DIR, { recursive: true });
  for (const room of [...GATES, ...CLIMBS, ...PERCHES]) {
    const file = path.join(ROOM_DIR, room.name + '.json');
    const old = fs.existsSync(file) ? JSON.parse(fs.readFileSync(file, 'utf8')) : {};
    const { grade } = old;
    fs.writeFileSync(file, JSON.stringify(grade ? { ...room, grade } : room, null, 1) + '\n');
  }
  console.log(`${GATES.length} gates, ${CLIMBS.length} climbs, ${PERCHES.length} high coins`);
}

main();
