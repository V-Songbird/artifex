// Parity corpus: filled and stroked text, aligned and measured.

'use strict';

module.exports = {
  name: 'text',
  size: { w: 160, h: 120 },
  seed: 1,
  outputs: ['raster'],
  draw(g) {
    g.fillStyle = '#fbf8f3';
    g.fillRect(0, 0, 160, 120);
    g.font = 'bold 28px sans-serif';
    g.textBaseline = 'alphabetic';
    g.textAlign = 'left';
    g.fillStyle = '#22223b';
    g.fillText('Ag', 10, 40);
    const w = g.measureText('Ag').width;
    g.fillRect(10, 46, w, 2);
    g.font = '24px serif';
    g.textAlign = 'center';
    g.textBaseline = 'middle';
    g.strokeStyle = '#9a031e';
    g.lineWidth = 1.5;
    g.strokeText('Wq', 110, 30);
    g.font = '11px monospace';
    g.textAlign = 'right';
    g.textBaseline = 'top';
    g.fillText('0123456789', 150, 90);
  },
};
