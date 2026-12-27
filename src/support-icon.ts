// UI3-style 16px coffee cup mark drawn inline, so the footer makes no provider requests.
export function createSupportIcon(): SVGSVGElement {
  const svg = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
  for (const [name, value] of Object.entries({ class: 'support-icon', viewBox: '0 0 16 16', fill: 'none', stroke: 'currentColor', 'stroke-width': '1.25', 'stroke-linecap': 'round', 'stroke-linejoin': 'round', 'aria-hidden': 'true', focusable: 'false' })) svg.setAttribute(name, value);
  for (const d of [
    'M2.75 5.25h8v4.5A2.75 2.75 0 0 1 8 12.5H5.5a2.75 2.75 0 0 1-2.75-2.75v-4.5Z',
    'M10.75 6.25h1a1.75 1.75 0 0 1 0 3.5h-1',
    'M5.25 2.25V3.5M8 2.25V3.5',
  ]) {
    const path = document.createElementNS(svg.namespaceURI, 'path');
    path.setAttribute('d', d);
    svg.append(path);
  }
  return svg;
}
