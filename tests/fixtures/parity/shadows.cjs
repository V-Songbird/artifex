// Parity corpus: shadows, blurred and offset, under a filled shape and a stroke.

'use strict';

module.exports = {
  name: 'shadows',
  size: { w: 160, h: 120 },
  seed: 1,
  outputs: ['raster'],
  draw(g) {
    g.fillStyle = '#eef0f2';
    g.fillRect(0, 0, 160, 120);
    g.shadowColor = 'rgba(10, 20, 40, 0.6)';
    g.shadowBlur = 8;
    g.shadowOffsetX = 5;
    g.shadowOffsetY = 4;
    g.fillStyle = '#4361ee';
    g.fillRect(20, 20, 50, 50);
    g.shadowBlur = 0;
    g.shadowOffsetX = -3;
    g.shadowOffsetY = 6;
    g.strokeStyle = '#f72585';
    g.lineWidth = 5;
    g.beginPath();
    g.arc(115, 60, 28, 0, Math.PI * 2);
    g.stroke();
  },
};
