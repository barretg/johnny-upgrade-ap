// What does it take to reach each place in a dungeon, and how does that unfold over a run?
//
// Requirements are kept per stat, as alternatives: [{ speed, jump, doubleJump, hearts, ammo, gun, time }].
// Along a path, Speed, Jump and Double Jump are each the highest any room asks for, while hearts
// and ammo are SPENT, so they add up. Each round starts over from the spawn, so every place is
// priced as one walk from there and one-way drops can strand nobody.

const LADDER = require('../../solver/ladder.js');
const TIMER = require('../../solver/timer.js');
const { CELL } = require('./cell.js');

// The game's item pool as the logic sees it. One Speed is given at the start, as in the apworld.
const POOL = { speed: 9, jump: 10, doubleJump: 1, hearts: 4, ammo: 10, gun: 1, time: TIMER.MAX_TIME_TIER };
const START = { speed: 1, jump: 0, doubleJump: 0, hearts: 1, ammo: 0, gun: 0, time: 0 };
const STATS = Object.keys(START);
const SPEED_TIERS = 10;
const HAZARD_WAIT = 200; // longest wait, in frames, for a patrol or a beam to come round again
const FALL = 45;

const WALK = []; // WALK[speed][px / 10] = frames from a standstill
for (let speed = 1; speed <= SPEED_TIERS; speed++) {
  const row = [0];
  let v = 0, x = 0;
  for (let f = 1; row.length <= 400; f++) {
    v = (v + LADDER.moveAccel(speed)) * 0.8;
    x += v;
    while (row.length * 10 <= x) row.push(f);
  }
  WALK[speed] = row;
}
const walk = (speed, px) => WALK[speed][Math.ceil(Math.abs(px) / 10)];

const COSTS = ['jump', 'doubleJump', 'hearts', 'ammo', 'frames'];
const covers = (a, b, keys) => keys.every((k) => a[k] <= b[k]);

/** Add `item` unless something at least as good is there; drop whatever it improves on. */
function addBest(list, item, keys) {
  if (list.some((o) => covers(o, item, keys))) return false;
  for (let i = list.length - 1; i >= 0; i--) if (covers(item, list[i], keys)) list.splice(i, 1);
  list.push(item);
  return true;
}

/** byName.get(room)[speed] = the ways through it at that Speed tier. */
function roomTable(rooms) {
  const byName = new Map();
  for (const room of rooms) {
    const bySpeed = [];
    for (let speed = 1; speed <= SPEED_TIERS; speed++) {
      const ways = [];
      for (const o of room.grade.options) {
        if (o.speed > speed) continue;
        const { speed: _, ...way } = o;
        way.hearts -= 1; // from hearts owned to hearts spent
        if (room.hazards) way.frames += HAZARD_WAIT;
        addBest(ways, way, COSTS);
      }
      bySpeed[speed] = ways;
    }
    byName.set(room.name, bySpeed);
  }
  return byName;
}

const extend = (from, way, px, speed) => ({
  jump: Math.max(from.jump, way.jump),
  doubleJump: Math.max(from.doubleJump, way.doubleJump),
  hearts: from.hearts + way.hearts,
  ammo: from.ammo + way.ammo,
  frames: from.frames + way.frames + walk(speed, px),
});
const FREE = [{ jump: 0, doubleJump: 0, hearts: 0, ammo: 0, frames: 0 }];
const DROP = [{ ...FREE[0], frames: FALL }];

/** Where an edge leaves its hub, where it arrives in the next one, and what is in between. */
function edgePorts(e) {
  const right = e.side === 'R';
  const door = { out: right ? CELL.w + 50 : -50, in: right ? -50 : CELL.w + 50 };
  if (e.kind === 'walk' || e.kind === 'gate') return door;
  if (e.kind === 'climb') return { out: 250, in: 600 };
  const under = right ? CELL.w - CELL.holeW / 2 : CELL.holeW / 2;
  return { out: under, in: under };
}

/**
 * Requirements for every check, as alternatives.
 *
 * At each Speed tier: relax (hub, arrival point) states until nothing improves, then turn frames
 * into a Time Limit tier with `slack` for being a person.
 */
function solve(dungeon, table, slack) {
  const outgoing = dungeon.hubs.map(() => []);
  for (const e of dungeon.edges) outgoing[e.from].push({ ...e, ...edgePorts(e) });
  const results = dungeon.checks.map(() => []);

  for (let speed = 1; speed <= SPEED_TIERS; speed++) {
    const states = new Map(); // 'hub:x' -> { hub, x, ways }
    const queue = [];
    const arrive = (hub, x, way) => {
      const key = hub + ':' + x;
      if (!states.has(key)) states.set(key, { hub, x, ways: [] });
      const state = states.get(key);
      if (addBest(state.ways, way, COSTS)) queue.push([state, way]);
    };
    arrive(0, dungeon.spawnX, FREE[0]);

    for (let i = 0; i < queue.length; i++) {
      const [state, from] = queue[i];
      if (!state.ways.includes(from)) continue; // beaten since it was queued
      for (const e of outgoing[state.hub]) {
        const ways = e.kind === 'walk' ? FREE : e.kind === 'drop' ? DROP : table.get(e.room)[speed];
        for (const way of ways) arrive(e.to, e.in, extend(from, way, e.out - state.x, speed));
      }
    }

    for (const state of states.values()) {
      dungeon.checks.forEach((c, i) => {
        if (c.hub !== state.hub) return;
        for (const from of state.ways) {
          for (const way of c.room ? table.get(c.room)[speed] : FREE) {
            const need = extend(from, way, c.at - state.x, speed);
            if (c.beyond) need.frames += FALL + walk(speed, c.beyond); // a drop out of the maze, then a walk
            const time = TIMER.timeTierForFrames(Math.ceil(need.frames * slack));
            const { frames, ...stats } = need;
            stats.hearts += 1;
            stats.ammo = Math.max(stats.ammo, c.ammo || 0);
            stats.gun = +(stats.ammo > 0); // ammo without the gun fires nothing
            if (time === null || stats.hearts > 5 || stats.ammo > 10) continue;
            addBest(results[i], { speed, ...stats, time }, STATS);
          }
        }
      });
    }
  }
  return results;
}

function shuffledPool(rand) {
  const items = Object.entries(POOL).flatMap(([stat, n]) => Array(n).fill(stat));
  for (let i = items.length - 1; i > 0; i--) {
    const j = Math.floor(rand() * (i + 1));
    [items[i], items[j]] = [items[j], items[i]];
  }
  return items;
}

/**
 * Play `runs` random item orders and watch the checks open up.
 *
 * `droughts` is how many upgrades in a row opened nothing, counted until the last check opens.
 * Random order stands in for a multiworld, where the order is somebody else's doing.
 */
function simulate(requirements, rand, runs) {
  const droughts = [];
  const opened = []; // checks in logic after each item, averaged
  let atStart = 0, longest = 0;
  for (let run = 0; run < runs; run++) {
    const have = { ...START };
    let closed = requirements.filter((options) => !options.some((o) => covers(o, have, STATS)));
    atStart = requirements.length - closed.length;
    let dry = 0, worst = 0;
    shuffledPool(rand).forEach((stat, n) => {
      have[stat]++;
      const left = closed.length ? closed.filter((options) => !options.some((o) => covers(o, have, STATS))) : closed;
      opened[n] = (opened[n] || 0) + (requirements.length - left.length) / runs;
      if (!closed.length) return;
      dry++;
      if (left.length < closed.length) {
        droughts.push(dry);
        worst = Math.max(worst, dry);
        dry = 0;
      }
      closed = left;
    });
    longest += worst / runs;
  }
  droughts.sort((a, b) => a - b);
  const mean = droughts.reduce((a, b) => a + b, 0) / droughts.length;
  return { atStart, mean, p90: droughts[Math.floor(droughts.length * 0.9)], longest, opened };
}

module.exports = { POOL, START, STATS, covers, roomTable, solve, simulate };
