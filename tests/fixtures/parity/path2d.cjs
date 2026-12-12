// Parity corpus: Path2D objects, one from SVG path data and one built by calls,
// filled under the even-odd rule, stroked and used as a clip.

'use strict';

module.exports = {
  name: 'path2d',
  size: { w: 160, h: 120 },
  seed: 1,
  outputs: ['raster'],
  draw(g) {
    g.fillStyle = '#f5f3f0';
    g.fillRect(0, 0, 160, 120);
    const star = new Path2D('M40 10 L52 46 L88 46 L58 68 L70 104 L40 82 L10 104 L22 68 L-8 46 L28 46 Z');
    g.fillStyle = '#5f0f40';
    g.fill(star, 'evenodd');
    const ring = new Path2D();
    ring.arc(120, 60, 30, 0, Math.PI * 2);
    ring.arc(120, 60, 15, 0, Math.PI * 2, true);
    g.lineWidth = 2;
    g.strokeStyle = '#0f4c5c';
    g.stroke(ring);
    g.save();
    g.clip(ring);
    g.fillStyle = '#fb8b24';
    g.fillRect(80, 20, 80, 80);
    g.restore();
  },
};
