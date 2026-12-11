'use strict';
// A film whose sound() reads a property of null on line 11, column 7.
module.exports = {
  name: 'throw-sound',
  size: { w: 64, h: 36 },
  seed: 1,
  time: { duration: 1, hz: 4 },
  draw(g) { g.fillStyle = '#fff'; g.fillRect(0, 0, 64, 36); },
  sound(ctx) {
    const o = null;
    o.connect(ctx.destination);
  },
};
