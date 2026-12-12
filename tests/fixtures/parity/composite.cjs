// Parity corpus: each globalCompositeOperation core/ and examples/ use, one
// tile each: a disc composited over two bars, inside the tile's own clip so an
// operation that replaces what lies outside its shape stays in its tile.

'use strict';

const OPS = ['source-over', 'copy', 'lighter', 'soft-light', 'color', 'multiply', 'screen'];

module.exports = {
  name: 'composite',
  size: { w: 160, h: 120 },
  seed: 1,
  outputs: ['raster'],
  draw(g) {
    g.fillStyle = '#7a7a7a';
    g.fillRect(0, 0, 160, 120);
    OPS.forEach((op, i) => {
      const x = (i % 4) * 40, y = Math.floor(i / 4) * 60;
      g.save();
      g.beginPath();
      g.rect(x, y, 40, 60);
      g.clip();
      g.fillStyle = '#1f6f8b';
      g.fillRect(x + 4, y + 6, 14, 48);
      g.fillStyle = '#f2c14e';
      g.fillRect(x + 22, y + 6, 14, 48);
      g.globalCompositeOperation = op;
      g.globalAlpha = 0.8;
      g.fillStyle = '#d1495b';
      g.beginPath();
      g.arc(x + 20, y + 30, 15, 0, Math.PI * 2);
      g.fill();
      g.restore();
    });
  },
};
