// Parity corpus: a filter blur over a hard-edged shape and a thin line.

'use strict';

module.exports = {
  name: 'blur',
  size: { w: 160, h: 120 },
  seed: 1,
  outputs: ['raster'],
  draw(g) {
    g.fillStyle = '#101010';
    g.fillRect(0, 0, 160, 120);
    g.filter = 'blur(4px)';
    g.fillStyle = '#ffd166';
    g.fillRect(30, 30, 60, 60);
    g.filter = 'blur(1.5px)';
    g.strokeStyle = '#06d6a0';
    g.lineWidth = 1;
    g.beginPath();
    g.moveTo(100, 10);
    g.lineTo(150, 110);
    g.stroke();
    g.filter = 'none';
  },
};
