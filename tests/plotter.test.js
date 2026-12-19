'use strict';

const test = require('node:test');
const assert = require('node:assert');
const { VectorSurface, plotSVG, svgManifest } = require('../core/surface-vector.js');

const S = (o) => new VectorSurface({ w: 100, h: 100 }, o);
const pathTags = (svg) => svg.match(/<path [^>]*\/>/g) || [];
const strokeTags = (svg) => pathTags(svg).filter((s) => s.includes('fill="none"'));
const dOf = (tag) => /d="([^"]*)"/.exec(tag)[1];

function line(g, x0, y0, x1, y1, colour = '#000000', width = 1) {
  g.strokeStyle = colour; g.lineWidth = width;
  g.beginPath(); g.moveTo(x0, y0); g.lineTo(x1, y1); g.stroke();
}

function box(g, x, y, w, h, colour = '#ffffff') { g.fillStyle = colour; g.fillRect(x, y, w, h); }

test('plotSVG sizes a drawing without rescaling its coordinates, recipe or travel figures', () => {
  const manifest = { seed: 12, title: 'A & B <paper>' };
  const g = new VectorSurface({ w: 200, h: 100 }, { background: '#fff', manifest });
  g.translate(2, 4);
  g.scale(2, 2);
  g.lineCap = 'round';
  g.lineJoin = 'bevel';
  line(g, 60, 20, 40, 20, '#123');
  line(g, 0, 5, 5, 10, 'rgb(20, 30, 40)');
  line(g, 10, 0, 0, 0, '#123', 3);
  const source = g.toSVG(), plain = plotSVG(source);
  const paper = { width: 21, unit: 'cm' };
  const { svg, before, after } = plotSVG(source, paper);
  assert.equal(plotSVG(source, paper).svg, svg);
  assert.match(svg, /xmlns:inkscape="http:\/\/www\.inkscape\.org\/namespaces\/inkscape"/);
  assert.match(svg, /width="21cm" height="10.5cm" viewBox="0 0 200 100"/);
  assert.match(plotSVG(source, { width: 8.5, unit: 'in' }).svg, /width="8.5in" height="4.25in"/);
  assert.deepStrictEqual(svgManifest(svg), manifest);
  assert.doesNotMatch(svg, /<rect|transform=/);
  const tags = strokeTags(svg);
  assert.deepStrictEqual(tags, strokeTags(plain.svg));
  assert.match(tags[0], /d="M2 4L22 4" fill="none" stroke="#123" stroke-width="6" stroke-linecap="round" stroke-linejoin="bevel"/);
  assert.deepStrictEqual(before, plain.before);
  assert.deepStrictEqual(after, plain.after);
  assert.equal(after.strokes, 3);
  assert.equal(svg.slice(svg.indexOf('</metadata>')), '</metadata>'
    + '<g id="pen-1" inkscape:groupmode="layer" inkscape:label="#123">' + tags[0] + tags[1] + '</g>'
    + '<g id="pen-2" inkscape:groupmode="layer" inkscape:label="rgb(20, 30, 40)">' + tags[2] + '</g></svg>');
  assert.equal(plain.svg, source.slice(0, source.indexOf('<path')) + tags.join('') + '</svg>');
});

test('plotSVG keeps distinct colour spellings and multiple subpaths in physical pen layers', () => {
  const g = S();
  for (const colour of ['#aaa', '#AAAAAA', 'hsl(0 0% 67% / 100%)']) {
    g.strokeStyle = colour;
    g.beginPath();
    g.arc(25, 25, 10, 0, Math.PI);
    g.moveTo(5, 5);
    g.bezierCurveTo(10, 10, 12, 20, 20, 25);
    g.closePath();
    g.stroke();
  }
  const { svg, after } = plotSVG(g.toSVG(), { width: 5, unit: 'in' });
  assert.equal(after.strokes, 6);
  assert.deepStrictEqual([...svg.matchAll(/inkscape:label="([^"]+)"/g)].map(m => m[1]),
    ['#aaa', '#AAAAAA', 'hsl(0 0% 67% / 100%)']);
  assert.equal(strokeTags(svg).filter(tag => dOf(tag).includes('A')).length, 3);
  assert.equal(strokeTags(svg).filter(tag => dOf(tag).endsWith('Z')).length, 3);
});

test('plotSVG refuses invalid paper sizes and any ink it cannot put in a pen layer', () => {
  const paper = { width: 21, unit: 'cm' };
  const g = S();
  line(g, 1, 1, 5, 5);
  const svg = g.toSVG();
  for (const width of [0, -1, NaN, Infinity, '21', undefined]) {
    assert.throws(() => plotSVG(svg, { width, unit: 'cm' }), /plotSVG:.*width/);
  }
  for (const unit of ['mm', 'px', undefined]) {
    assert.throws(() => plotSVG(svg, { width: 1, unit }), /plotSVG:.*unit/);
  }
  for (const draw of [
    s => box(s, 0, 0, 10, 10),
    s => { s.beginPath(); s.rect(0, 0, 5, 5); s.clip(); },
    s => line(s, 0, 0, 5, 5, s.createLinearGradient(0, 0, 5, 5)),
    s => { s.globalAlpha = 0.5; line(s, 0, 0, 5, 5); },
    s => { s.setLineDash([2, 3]); line(s, 0, 0, 5, 5); },
  ]) {
    const drawing = S();
    line(drawing, 1, 1, 5, 5);
    draw(drawing);
    assert.throws(() => plotSVG(drawing.toSVG(), paper), /plotSVG:.*solid strokes/);
  }
  assert.throws(() => plotSVG(svg, { ...paper, height: 9 }), /plotSVG:.*height/);
  for (const paint of [
    'transparent', '#abc8', 'rgba(10,20,30,0.5)', 'rgb(1 2 3 / 0.2)', 'rgb(1 2 / 0.2)', 'url(#paint)', 'black',
    'rgb(1/2/3)', 'rgb(1 2 3 1)', 'hsl(10,50,50)', 'rgb(1,2%,3%)',
  ]) {
    assert.throws(() => plotSVG(svg.replace('#000000', paint), paper), /plotSVG:.*opaque/);
  }
  for (const altered of [
    svg.replace('<svg ', '<svg transform="scale(2)" '),
    svg.replace('<path ', '<path transform="scale(2)" '),
    svg.replace('L5 5', 'Q2 2 5 5'),
    svg.replace('L5 5', 'L5'),
    svg.replace('</svg>', '<circle r="1"/></svg>'),
    svg.replace('</svg>', '<rect width="100" height="100" fill="#fff"/></svg>'),
  ]) assert.throws(() => plotSVG(altered, paper), /plotSVG:/);
  assert.throws(() => plotSVG(S({ background: '#fff' }).toSVG(), paper), /no drawable/);
  assert.throws(() => plotSVG(svg.replace('L5 5', ''), paper), /no drawable/);
});
