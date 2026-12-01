// Hermes line icons, shared by the Meet button (content.js) and the popup.
// Built with DOM calls instead of HTML strings so Google Meet's Trusted Types
// policy never gets involved. Every icon is drawn on a 16 x 16 grid.

const HermesIcons = (() => {
  const SVG_NS = 'http://www.w3.org/2000/svg';

  const SHAPES = {
    // The Hermes mark: a white H over a short purple rule, like the meeting tile.
    mark: [
      ['path', { d: 'M5 2v8M11 2v8M5 6h6', stroke: '#FFFFFF', 'stroke-width': 2, 'stroke-linecap': 'butt' }],
      ['path', { d: 'M5 13h6', stroke: '#7C3AED', 'stroke-width': 2, 'stroke-linecap': 'butt' }],
    ],
    spinner: [['circle', { cx: 8, cy: 8, r: 6, 'stroke-width': 2, 'stroke-dasharray': '28 10' }]],
    clock: [['circle', { cx: 8, cy: 8, r: 6.25 }], ['path', { d: 'M8 4.75V8l2.25 1.5' }]],
    admit: [
      ['circle', { cx: 6.5, cy: 5.5, r: 2.5 }],
      ['path', { d: 'M2 13.5c0-2.5 2-4 4.5-4s4.5 1.5 4.5 4' }],
      ['path', { d: 'M12.5 5v4M10.5 7h4' }],
    ],
    check: [['path', { d: 'M3 8.5l3 3 7-7' }]],
    alert: [['circle', { cx: 8, cy: 8, r: 6.25 }], ['path', { d: 'M8 4.75v3.75M8 11.25v.01' }]],
    info: [['circle', { cx: 8, cy: 8, r: 6.25 }], ['path', { d: 'M8 7.25v4M8 4.75v.01' }]],
    close: [['path', { d: 'M4.5 4.5l7 7M11.5 4.5l-7 7' }]],
    pencil: [['path', { d: 'M10.5 2.5l3 3-8 8h-3v-3z' }], ['path', { d: 'M9 4l3 3' }]],
    trash: [
      ['path', { d: 'M2.5 4.5h11M6 4.5V3h4v1.5M4 4.5l.75 9h6.5l.75-9' }],
      ['path', { d: 'M6.75 7v4M9.25 7v4' }],
    ],
    chevron: [['path', { d: 'M4 6l4 4 4-4' }]],
  };

  function create(name, size = 16) {
    const svg = document.createElementNS(SVG_NS, 'svg');
    setAttributes(svg, {
      viewBox: '0 0 16 16',
      width: size,
      height: size,
      fill: 'none',
      stroke: 'currentColor',
      'stroke-width': 1.5,
      'stroke-linecap': 'round',
      'stroke-linejoin': 'round',
      'aria-hidden': 'true',
      focusable: 'false',
    });
    for (const [tag, attributes] of SHAPES[name]) {
      const shape = document.createElementNS(SVG_NS, tag);
      setAttributes(shape, attributes);
      svg.append(shape);
    }
    return svg;
  }

  function setAttributes(node, attributes) {
    for (const [name, value] of Object.entries(attributes)) node.setAttribute(name, String(value));
  }

  return { create };
})();
