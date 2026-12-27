// UI3-style 16px icon set: a consistent 16px grid, 1.25px strokes with round
// joins, and compact geometry that matches Figma's UI3 icon language.
type Shape = { tag: 'path' | 'circle' | 'rect'; attributes: Record<string, string> };

const shapes = {
  select: [{ tag: 'path', attributes: { d: 'M3.8 2.35v10.1l2.7-2.35 1.65 3.55 1.65-.78-1.65-3.47h4.05L3.8 2.35Z', fill: 'currentColor', stroke: 'currentColor' } }],
  'full-page': [
    { tag: 'rect', attributes: { x: '3', y: '1.75', width: '10', height: '12.5', rx: '1.5' } },
    { tag: 'path', attributes: { d: 'M5.5 5.5h5M5.5 8h5M5.5 10.5h3' } },
  ],
  camera: [
    { tag: 'path', attributes: { d: 'M5.5 3.25h5l1.1 1.5h1.15a1.5 1.5 0 0 1 1.5 1.5v5.5a1.5 1.5 0 0 1-1.5 1.5h-9.5a1.5 1.5 0 0 1-1.5-1.5v-5.5a1.5 1.5 0 0 1 1.5-1.5h1.15l1.1-1.5Z' } },
    { tag: 'circle', attributes: { cx: '8', cy: '9.25', r: '2.4' } },
  ],
  pin: [{ tag: 'path', attributes: { d: 'M9.25 2h-2.5l.4 4.25L5.5 8v.75h5V8L8.85 6.25 9.25 2ZM8 8.75V14' } }],
  unpin: [
    { tag: 'path', attributes: { d: 'M9.25 2h-2.5l.4 4.25L5.5 8v.75h5V8L8.85 6.25 9.25 2ZM8 8.75V14' } },
    { tag: 'path', attributes: { d: 'm2.5 2.5 11 11' } },
  ],
  settings: [
    { tag: 'path', attributes: { d: 'M12.56 6.34 14.09 6.82 14.09 9.18 12.56 9.66 12.4 10.05 13.14 11.47 11.47 13.14 10.05 12.4 9.66 12.56 9.18 14.09 6.82 14.09 6.34 12.56 5.95 12.4 4.53 13.14 2.86 11.47 3.6 10.05 3.44 9.66 1.91 9.18 1.91 6.82 3.44 6.34 3.6 5.95 2.86 4.53 4.53 2.86 5.95 3.6 6.34 3.44 6.82 1.91 9.18 1.91 9.66 3.44 10.05 3.6 11.47 2.86 13.14 4.53 12.4 5.95Z' } },
    { tag: 'circle', attributes: { cx: '8', cy: '8', r: '2' } },
  ],
  minus: [{ tag: 'path', attributes: { d: 'M3.5 8h9' } }],
  close: [{ tag: 'path', attributes: { d: 'm3.75 3.75 8.5 8.5m0-8.5-8.5 8.5' } }],
  back: [{ tag: 'path', attributes: { d: 'M9.75 3.5 5 8l4.75 4.5M5 8h8.5' } }],
  sun: [
    { tag: 'circle', attributes: { cx: '8', cy: '8', r: '2.75' } },
    { tag: 'path', attributes: { d: 'M8 1.5V3m0 10v1.5M1.5 8H3m10 0h1.5M3.4 3.4l1.05 1.05m7.1 7.1 1.05 1.05m0-9.2-1.05 1.05m-7.1 7.1L3.4 12.6' } },
  ],
  moon: [{ tag: 'path', attributes: { d: 'M13.25 9.75A5.75 5.75 0 0 1 6.25 2.75 5.75 5.75 0 1 0 13.25 9.75Z' } }],
  system: [
    { tag: 'circle', attributes: { cx: '8', cy: '8', r: '5.75' } },
    { tag: 'path', attributes: { d: 'M8 2.25a5.75 5.75 0 0 1 0 11.5Z', fill: 'currentColor' } },
  ],
  save: [
    { tag: 'path', attributes: { d: 'M2.75 3.25a.75.75 0 0 1 .75-.75h7l2.75 2.75v7.5a.75.75 0 0 1-.75.75H3.5a.75.75 0 0 1-.75-.75v-9.5Z' } },
    { tag: 'path', attributes: { d: 'M5.5 2.5V6h4.5V2.5M5 13.5V9h6v4.5' } },
  ],
  restore: [{ tag: 'path', attributes: { d: 'M2.5 3v3h3M2.75 6a5.5 5.5 0 1 1 1.25 5.6' } }],
  copy: [
    { tag: 'rect', attributes: { x: '5.25', y: '5.25', width: '8', height: '8', rx: '1.5' } },
    { tag: 'path', attributes: { d: 'M10.75 5.25V4.25a1.5 1.5 0 0 0-1.5-1.5h-5a1.5 1.5 0 0 0-1.5 1.5v5a1.5 1.5 0 0 0 1.5 1.5h1' } },
  ],
  send: [{ tag: 'path', attributes: { d: 'M13.75 2.25 7.5 8.5m6.25-6.25-4.25 11.5-2-5.25-5.25-2 11.5-4.25Z' } }],
  download: [{ tag: 'path', attributes: { d: 'M8 2v8.25M4.75 7.25 8 10.5l3.25-3.25M2.75 11.5v1.25a1 1 0 0 0 1 1h8.5a1 1 0 0 0 1-1V11.5' } }],
  comment: [{ tag: 'path', attributes: { d: 'M13.25 9.5a1.75 1.75 0 0 1-1.75 1.75H6L2.75 14V4.5A1.75 1.75 0 0 1 4.5 2.75h7a1.75 1.75 0 0 1 1.75 1.75v5Z' } }],
  'comment-add': [
    { tag: 'path', attributes: { d: 'M13.25 9.5a1.75 1.75 0 0 1-1.75 1.75H6L2.75 14V4.5A1.75 1.75 0 0 1 4.5 2.75h7a1.75 1.75 0 0 1 1.75 1.75v5Z' } },
    { tag: 'path', attributes: { d: 'M8 5v3.5M6.25 6.75h3.5' } },
  ],
  edit: [{ tag: 'path', attributes: { d: 'M10.75 2.75a1.5 1.5 0 0 1 2.5 2.5L6 12.5l-3.25.75.75-3.25 7.25-7.25ZM9.5 4l2.5 2.5' } }],
  trash: [{ tag: 'path', attributes: { d: 'M2.75 4.25h10.5M6 4.25V3.25c0-.4.35-.75.75-.75h2.5c.4 0 .75.35.75.75v1M4 4.25l.55 8.5c.05.85.8 1.5 1.65 1.5h3.6c.85 0 1.6-.65 1.65-1.5L12 4.25M6.5 6.75v4.5M9.5 6.75v4.5' } }],
  parent: [{ tag: 'path', attributes: { d: 'M4.5 5.75 8 2.25l3.5 3.5M8 2.25v6.5a2.5 2.5 0 0 0 2.5 2.5h2.5' } }],
  check: [{ tag: 'path', attributes: { d: 'm3.25 8.25 3.25 3.25 6.25-6.5' } }],
  connect: [{ tag: 'path', attributes: { d: 'M4.5 11.5 11.5 4.5M5.25 4.5h6.25v6.25' } }],
  maximize: [{ tag: 'path', attributes: { d: 'M6.25 2.75H2.75V6.25M9.75 2.75h3.5V6.25M2.75 9.75v3.5h3.5M13.25 9.75v3.5h-3.5' } }],
  field: [
    { tag: 'rect', attributes: { x: '2.25', y: '4', width: '11.5', height: '8', rx: '1.5' } },
    { tag: 'path', attributes: { d: 'M5.25 6v4M8 8h3.25' } },
  ],
  expand: [{ tag: 'path', attributes: { d: 'M9.25 2.75h4v4M13.25 2.75 9 7M6.75 13.25h-4v-4M2.75 13.25 7 9' } }],
  collapse: [{ tag: 'path', attributes: { d: 'M2.75 6.25h3.5v-3.5M6.25 6.25 2.75 2.75M13.25 9.75h-3.5v3.5M9.75 9.75l3.5 3.5' } }],
  chevron: [{ tag: 'path', attributes: { d: 'm4.25 6.25 3.75 3.75 3.75-3.75' } }],
  device: [
    { tag: 'rect', attributes: { x: '1.75', y: '2.75', width: '12.5', height: '8', rx: '1.5' } },
    { tag: 'path', attributes: { d: 'M5.25 13.25h5.5M8 10.75v2.5' } },
  ],
} as const satisfies Record<string, readonly Shape[]>;
type IconName = keyof typeof shapes;

export function icon(name: IconName): SVGSVGElement {
  const svg = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
  for (const [attribute, value] of Object.entries({ class: 'button-icon', viewBox: '0 0 16 16', fill: 'none', stroke: 'currentColor', 'stroke-width': '1.25', 'stroke-linecap': 'round', 'stroke-linejoin': 'round', 'aria-hidden': 'true', focusable: 'false' })) svg.setAttribute(attribute, value);
  const iconShapes: readonly Shape[] = shapes[name];
  for (const shape of iconShapes) {
    const child = document.createElementNS(svg.namespaceURI, shape.tag);
    for (const [attribute, value] of Object.entries(shape.attributes)) child.setAttribute(attribute, value);
    svg.append(child);
  }
  return svg;
}

export function renderIcons(root: ParentNode): void {
  for (const placeholder of root.querySelectorAll<HTMLElement>('[data-icon]')) {
    const name = placeholder.dataset.icon;
    if (name && Object.hasOwn(shapes, name)) placeholder.replaceChildren(icon(name as IconName));
  }
}
