// Parity corpus: joins, caps and dashes. Each join and each cap on a thick
// zigzag, a dashed line with an offset, and a sharp corner under a low miter limit.

'use strict';

module.exports = {
  name: 'strokes',
  size: { w: 160, h: 120 },
  seed: 1,
  outputs: ['raster'],
  draw(g) {
    g.fillStyle = '#ffffff';
    g.fillRect(0, 0, 160, 120);
    g.strokeStyle = '#202830';
    g.lineWidth = 7;
    ['miter', 'round', 'bevel'].forEach((join, i) => {
      g.lineJoin = join;
      g.beginPath();
      g.moveTo(10 + i * 50, 40);
      g.lineTo(25 + i * 50, 12);
      g.lineTo(40 + i * 50, 40);
      g.stroke();
    });
    ['butt', 'round', 'square'].forEach((cap, i) => {
      g.lineCap = cap;
      g.beginPath();
      g.moveTo(20 + i * 50, 58);
      g.lineTo(40 + i * 50, 58);
      g.stroke();
    });
    g.lineCap = 'butt';
    g.lineWidth = 3;
    g.setLineDash([8, 4, 2, 4]);
    g.lineDashOffset = 3;
    g.beginPath();
    g.moveTo(10, 80);
    g.lineTo(150, 86);
    g.stroke();
    g.setLineDash(g.getLineDash().length ? [] : [1]);
    g.lineWidth = 6;
    g.lineJoin = 'miter';
    g.miterLimit = 2;
    g.beginPath();
    g.moveTo(20, 115);
    g.lineTo(80, 96);
    g.lineTo(140, 115);
    g.stroke();
  },
};
