// Parity corpus: pixels written with putImageData, read back with getImageData,
// changed and written again.

'use strict';

module.exports = {
  name: 'pixels',
  size: { w: 160, h: 120 },
  seed: 1,
  outputs: ['raster'],
  draw(g) {
    const img = g.createImageData(160, 120);
    const d = img.data;
    for (let y = 0, i = 0; y < 120; y++) {
      for (let x = 0; x < 160; x++, i += 4) {
        d[i] = (x * 3) & 255;
        d[i + 1] = (y * 2) & 255;
        d[i + 2] = ((x ^ y) * 5) & 255;
        d[i + 3] = 255;
      }
    }
    g.putImageData(img, 0, 0);
    g.fillStyle = 'rgba(255, 255, 255, 0.5)';
    g.fillRect(20, 20, 60, 40);
    const back = g.getImageData(10, 10, 80, 60);
    for (let i = 0; i < back.data.length; i += 4) back.data[i] = 255 - back.data[i];
    g.putImageData(back, 70, 50);
  },
};
