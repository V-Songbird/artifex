// Parity corpus: linear, radial and conic gradients, each over its own panel.

'use strict';

module.exports = {
  name: 'gradients',
  size: { w: 160, h: 120 },
  seed: 1,
  outputs: ['raster'],
  draw(g) {
    const linear = g.createLinearGradient(0, 0, 160, 40);
    linear.addColorStop(0, '#0b1d51');
    linear.addColorStop(0.5, '#f4a259');
    linear.addColorStop(1, 'rgba(255, 255, 255, 0.4)');
    g.fillStyle = linear;
    g.fillRect(0, 0, 160, 40);
    const radial = g.createRadialGradient(40, 80, 4, 46, 76, 38);
    radial.addColorStop(0, '#fff6d5');
    radial.addColorStop(1, '#5b2a86');
    g.fillStyle = radial;
    g.fillRect(0, 40, 80, 80);
    const conic = g.createConicGradient(0.7, 120, 80);
    conic.addColorStop(0, '#e63946');
    conic.addColorStop(0.33, '#2a9d8f');
    conic.addColorStop(0.66, '#e9c46a');
    conic.addColorStop(1, '#e63946');
    g.fillStyle = conic;
    g.fillRect(80, 40, 80, 80);
  },
};
