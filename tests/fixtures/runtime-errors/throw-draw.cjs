'use strict';
const helper = require(
  './throw-helper.cjs'
);
module.exports = {
  name: 'throw-draw',
  size: { w: 64, h: 36 },
  seed: 1,
  time: { duration: 1, hz: 4 },
  draw(g, s, t) {
    if (t > 0.4) throw new Error('draw line 11');
    helper.boom(t > 0.2 ? 'from draw' : '');
    g.fillStyle = '#fff'; g.fillRect(0, 0, 64, 36);
  },
};
