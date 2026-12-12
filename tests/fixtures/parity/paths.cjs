// Parity corpus: paths and arcs. Straight, curved and arc segments, closed and
// open, filled under both fill rules and stroked, beside the rectangle calls.

'use strict';

module.exports = {
  name: 'paths',
  size: { w: 160, h: 120 },
  seed: 1,
  outputs: ['raster'],
  draw(g) {
    g.fillStyle = '#f2efe6';
    g.fillRect(0, 0, 160, 120);
    g.clearRect(150, 0, 10, 10);
    g.fillStyle = '#2b4c7e';
    g.beginPath();
    g.moveTo(10, 50);
    g.lineTo(40, 10);
    g.bezierCurveTo(60, 0, 70, 40, 50, 50);
    g.quadraticCurveTo(30, 60, 10, 50);
    g.closePath();
    g.fill();
    g.beginPath();
    g.arc(100, 30, 22, 0.3, Math.PI * 1.7);
    g.arcTo(140, 10, 150, 50, 12);
    g.ellipse(120, 40, 18, 9, 0.5, 0, Math.PI * 2);
    g.fill('evenodd');
    g.lineWidth = 2.5;
    g.strokeStyle = '#b8432f';
    g.stroke();
    g.beginPath();
    g.rect(12, 70, 40, 30);
    g.roundRect(64, 66, 40, 40, 9);
    g.fillStyle = 'rgba(40, 120, 90, 0.6)';
    g.fill();
    g.strokeRect(112.5, 70.5, 36, 30);
  },
};
