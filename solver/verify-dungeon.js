#!/usr/bin/env node
// Can the assembled dungeon really be done the way its logic says?
//
//   node solver/verify-dungeon.js mapeditor/maps/dungeon-1.json            # every requirement
//   node solver/verify-dungeon.js mapeditor/maps/dungeon-1.json --limit 8  # a spread of them
//
// Requirements are combined from rooms that were each graded alone. This runs the whole map at
// exactly the stats each alternative names and asks whether its checks are reached in its time:
//
//   MISSING  not reached at all. Logic would promise a check that cannot be had: the one failure
//            that can make a seed unbeatable. The beam throws states away, most of all
//            with hearts to spend, so a miss is retried with a wide beam and a 2^28 visited table
//            (2^26 filled up on dungeon-2 and reported two reachable coins missing).
//   LATE     reached, but after the named Time Limit runs out.
//
// The other direction, a check that can be had EARLIER than its logic says, is expected and
// harmless: rooms are graded without a run-up. It is counted, not failed.

const fs = require('fs');
const path = require('path');
const TIMER = require('./timer');

const WIDE_BEAM = 2000;

function parseArgs(argv) {
  const file = argv.find((a) => a.endsWith('.json'));
  const flag = (name) => (argv.includes('--' + name) ? Number(argv[argv.indexOf('--' + name) + 1]) : undefined);
  if (!file) throw new Error('usage: verify-dungeon.js <map.json> [--limit N]');
  return { mapPath: path.resolve(file), limit: flag('limit') || Infinity };
}

function main() {
  const { mapPath, limit } = parseArgs(process.argv.slice(2));
  const { checks } = JSON.parse(fs.readFileSync(mapPath.replace(/\.json$/, '.logic.json'), 'utf8'));
  process.env.JU_MAP = mapPath; // fastsim reads its map when it is required
  const F = require('./fastsim');
  const SETTINGS = require('./settings');

  // One search answers for every check at once, so group the claims by the stats they name.
  const claims = new Map();
  for (const check of checks) {
    for (const { time, ...stats } of check.requires) {
      const key = Object.values(stats).join('/');
      if (!claims.has(key)) claims.set(key, { stats, wants: [] });
      claims.get(key).wants.push({ check, time });
    }
  }
  const all = [...claims.values()];
  const step = Math.max(1, all.length / limit);
  const chosen = all.filter((_, i) => Math.floor(i / step) !== Math.floor((i - 1) / step));

  const coins = new Map(F.COINS.map((c) => [`${c.x},${c.y}`, c.i]));
  const frameOf = (check, res) => {
    if (check.kind === 'colGun') return res.gunFrame;
    if (check.kind === 'boss') return res.gateFrame;
    return res.coinFrame[coins.get(`${check.x},${check.y}`)];
  };

  const run = (stats, wants, wide) => F.search({
    ...SETTINGS, ...(wide ? { beamCap: WIDE_BEAM, hashBits: 28 } : {}),
    maxFrames: TIMER.framesAllowed(Math.max(...wants.map((w) => w.time))),
    spdTier: stats.speed, jmpTier: stats.jump, doubleJump: !!stats.doubleJump,
    energyTier: stats.hearts, ammoTier: stats.ammo,
  });
  const inTime = (res, { check, time }) => {
    const frame = frameOf(check, res);
    if (frame === undefined) throw new Error(`${check.name} is not in the map`);
    return frame >= 0 && frame <= TIMER.framesAllowed(time);
  };

  let missing = 0, late = 0, early = 0, confirmed = 0;
  for (const { stats, wants } of chosen) {
    const t0 = Date.now();
    const label = Object.entries(stats).map(([k, v]) => `${k} ${v}`).join(', ');
    const res = run(stats, wants, false);
    const retry = wants.filter((w) => !inTime(res, w));
    const wide = retry.length ? run(stats, retry, true) : null;
    const failed = retry.filter((w) => !inTime(wide, w));
    confirmed += wants.length - failed.length;

    for (const { check, time } of failed) {
      const frame = frameOf(check, wide);
      if (frame < 0) missing++; else late++;
      console.log(`${frame < 0 ? 'MISSING ' : 'LATE    '} ${check.name} at ${label}, time ${time}` +
        (frame < 0 ? '' : `: reached on frame ${frame}`) + (wide.stats.truncated ? ' (search truncated)' : ''));
    }
    const within = (o) => Object.keys(stats).every((k) => o[k] <= stats[k]);
    early += checks.filter((c) => frameOf(c, res) >= 0 && !c.requires.some(within)).length;
    console.log(`${label}: ${wants.length} claims, ${((Date.now() - t0) / 1000).toFixed(0)}s${wide ? `, ${retry.length} retried` : ''}`);
  }
  console.log(`\n${chosen.length} of ${all.length} stat lines run: ${confirmed} claims confirmed, ${missing} missing, ${late} late; ` +
    `${early} checks reachable earlier than logic says`);
  if (missing || late) process.exitCode = 1;
}

main();
