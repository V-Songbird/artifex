// Parity corpus: clipping and transforms. Nested clips under translate, rotate,
// scale and transform, set and reset transforms, read back and restored.

'use strict';

module.exports = {
  name: 'clip',
  size: { w: 160, h: 120 },
  seed: 1,
  outputs: ['raster'],
  draw(g) {
    g.reset();
    const base = g.getTransform();
    g.fillStyle = '#1d2a33';
    g.fillRect(0, 0, 160, 120);
    g.save();
    g.translate(80, 60);
    g.rotate(0.4);
    g.scale(1.2, 0.8);
    g.beginPath();
    g.arc(0, 0, 45, 0, Math.PI * 2);
    g.clip();
    g.fillStyle = '#e0c068';
    g.fillRect(-60, -60, 120, 120);
    g.transform(1, 0.3, -0.2, 1, 5, 0);
    g.beginPath();
    g.rect(-30, -20, 60, 40);
    g.clip();
    g.fillStyle = '#3c6e71';
    g.fillRect(-60, -60, 120, 120);
    g.restore();
    g.setTransform(1, 0, 0, 1, 10, 10);
    g.fillStyle = '#d9d9d9';
    g.fillRect(0, 0, 12, 12);
    g.resetTransform();
    g.setTransform(base);
    g.fillRect(140, 100, 12, 12);
  },
};
