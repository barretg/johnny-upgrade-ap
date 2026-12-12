// The maze cell, and the room files that fill it.
//
// One cell is 800 x 400 of air sharing a 100px wall or slab with each neighbour. These numbers are
// shared by the room builder, the grader and the generator: a room graded in a cell of any other
// size would carry an answer to a different question.

const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const SETTINGS = require('../../solver/settings.js');

const CELL = {
  w: 800, h: 400, wall: 100, slab: 100,
  pitchX: 900, pitchY: 500,
  door: 140,                  // the player is 60 x 90
  shaftX: 280, shaftW: 240,   // the opening a climb goes up through
  holeW: 180,                 // a drop, tight against a side wall
};
const ROOM_DIR = path.resolve(__dirname, '..', 'rooms');

// A grade describes geometry under one set of simulator settings. Change either and it is void.
function roomHash(room) {
  const { mapId, ...settings } = SETTINGS;
  const { objects, start, goal, type } = room;
  return crypto.createHash('sha1').update(JSON.stringify([CELL, settings, type, objects, start, goal]))
    .digest('hex').slice(0, 12);
}

function loadRooms() {
  return fs.readdirSync(ROOM_DIR).filter((f) => f.endsWith('.json')).sort().map((f) => {
    const room = JSON.parse(fs.readFileSync(path.join(ROOM_DIR, f), 'utf8'));
    const fresh = room.grade && room.grade.hash === roomHash(room);
    return { ...room, file: path.join(ROOM_DIR, f), grade: fresh ? room.grade : null };
  });
}

module.exports = { CELL, ROOM_DIR, roomHash, loadRooms };
