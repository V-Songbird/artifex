// Parity corpus: drawImage in its three forms, smoothed and not, and a pattern,
// from a small canvas the piece draws first.

'use strict';

module.exports = {
  name: 'images',
  size: { w: 160, h: 120 },
  seed: 1,
  outputs: ['raster'],
  draw(g) {
    const tile = g.canvas.ownerDocument.createElement('canvas');
    tile.width = 12;
    tile.height = 12;
    const t = tile.getContext('2d');
    t.fillStyle = '#264653';
    t.fillRect(0, 0, 12, 12);
    t.fillStyle = '#e76f51';
    t.fillRect(0, 0, 6, 6);
    t.fillRect(6, 6, 6, 6);
    t.fillStyle = '#e9c46a';
    t.beginPath();
    t.arc(6, 6, 3, 0, Math.PI * 2);
    t.fill();
    g.fillStyle = '#ffffff';
    g.fillRect(0, 0, 160, 120);
    g.drawImage(tile, 4, 4);
    g.imageSmoothingEnabled = true;
    g.drawImage(tile, 20, 4, 50, 50);
    g.imageSmoothingEnabled = false;
    g.drawImage(tile, 2, 2, 8, 8, 76, 4, 50, 50);
    g.imageSmoothingEnabled = true;
    g.fillStyle = g.createPattern(tile, 'repeat');
    g.save();
    g.translate(3, 0);
    g.fillRect(4, 62, 150, 52);
    g.restore();
  },
};
