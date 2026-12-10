// Shared line weight and a 24-unit grid keep field controls legible at HUD scale.
const paths = {
  quests: 'M6 3h13v17H7a2 2 0 0 1 0-4h12M8 3v13m3-9h5m-5 4h4',
  map: 'm3 6 6-3 6 3 6-3v15l-6 3-6-3-6 3zM9 3v15m6-12v15',
  travel: 'M12 2 5 12l7-2 7 2-7-10ZM6 15l6 6 6-6m-6-5v11',
  servants: 'M8 13a4 4 0 1 0 0-8 4 4 0 0 0 0 8ZM2 21c0-4 3-6 6-6s6 2 6 6m1-15c5 0 6 6 1 8m0 2c3 0 5 2 5 5',
  equipment: 'M5 8h14l2 12H3L5 8Zm3 0V6a4 4 0 0 1 8 0v2m-12 4 8 3 8-3m-8 3v3',
  settings: 'M3 6h5m4 0h9M3 12h11m4 0h3M3 18h2m4 0h12M8 3v6m6 0v6m-6 0v6',
  coop: 'M12 3l4 4-4 4-4-4zM4 11l4 4-4 4-3-4zm16 0 3 4-3 4-4-4zM8 18l4 3 4-3',
  melee: 'M5 4l13 13m-1-13L6 17M4 15l5 5m6-5l5 5M5 4l4 1-3 3M17 4l-4 1 3 3',
  evade: 'M5 8h10m-4-4 4 4-4 4M19 16H9m4-4-4 4 4 4',
  skill: 'M12 3v4m0 10v4M3 12h4m10 0h4M5.6 5.6l2.8 2.8m7.2 7.2 2.8 2.8M5.6 18.4l2.8-2.8m7.2-7.2 2.8-2.8M12 8l4 4-4 4-4-4z',
  ultimate: 'M12 2l8 10-8 10L4 12zM12 7l4 5-4 5-4-5z',
} as const;
export type InterfaceIcon = keyof typeof paths;
export function interfaceIcon(name: InterfaceIcon, className = 'world-glyph') {
  const ns = 'http://www.w3.org/2000/svg';
  const icon = document.createElementNS(ns, 'svg'), shape = document.createElementNS(ns, 'path');
  icon.setAttribute('class', className);
  icon.setAttribute('viewBox', '0 0 24 24');
  icon.setAttribute('aria-hidden', 'true');
  shape.setAttribute('d', paths[name]);
  shape.setAttribute('fill', 'none');
  shape.setAttribute('stroke', 'currentColor');
  shape.setAttribute('stroke-width', '1.5');
  shape.setAttribute('stroke-linecap', 'round');
  shape.setAttribute('stroke-linejoin', 'round');
  icon.append(shape);
  return icon;
}
