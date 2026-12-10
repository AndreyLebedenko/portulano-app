// The pictograms of the panels (step 11, Р-5.6) and of the other buttons (the viewer page, view.html, too): inline SVG drawn in outline with one line width, coloured by
// `currentColor` (so a disabled or a selected button shows it). No files, no network: the app works offline.
// Also the button that carries one: its name is in aria-label and title only.

const PATHS = {
  menu: '<path d="M4 7h16M4 12h16M4 17h16"/>',
  select: '<path d="M6 3.5l12 9-5.2.9 2.9 5.9-2.7 1.3-2.9-5.9L6 18.5z"/>',
  exit: '<path d="M9 4v5H4M15 4v5h5M9 20v-5H4M15 20v-5h5"/>',
  undo: '<path d="M9 14L4 9l5-5M4 9h10.5a5.5 5.5 0 010 11H11"/>',
  redo: '<path d="M15 14l5-5-5-5M20 9H9.5a5.5 5.5 0 000 11H13"/>',
  paste:
    '<path d="M9 4.5H6.5A1.5 1.5 0 005 6v13.5A1.5 1.5 0 006.5 21h11a1.5 1.5 0 001.5-1.5V6a1.5 1.5 0 00-1.5-1.5H15"/><rect x="9" y="2.5" width="6" height="4" rx="1"/><path d="M12 10v7M9 14l3 3 3-3"/>',
  show: '<rect x="3" y="4" width="18" height="12.5" rx="1.5"/><path d="M8 21h8M12 16.5V21M10 7.5l5 2.75L10 13z"/>',
  pen: '<path d="M4 20l1.1-4.2L16.2 4.7a2.2 2.2 0 013.1 3.1L8.2 18.9zM14 7l3 3"/>',
  eraser: '<path d="M8.5 19.5l-5-5a1.4 1.4 0 010-2l9-9a1.4 1.4 0 012 0l6 6a1.4 1.4 0 010 2l-8 8zM7.5 8.5l8 8M8.5 20H21"/>',
  lasso: '<ellipse cx="12" cy="9.5" rx="9" ry="6" stroke-dasharray="3.4 2.6"/><path d="M7 14.8c-2 1-1.8 3 0 3.2s2.2 2 .2 3.5"/>',
  selectAll: '<rect x="3.5" y="3.5" width="17" height="17" rx="1" stroke-dasharray="3.4 3.4"/><rect x="8" y="8" width="8" height="8" rx="1" fill="currentColor"/>',
  newCanvas: '<rect x="3" y="5" width="18" height="14" rx="2"/><path d="M12 9v6M9 12h6"/>',
  newText: '<path d="M3.5 6.5v-2h12v2M9.5 4.5V19M7 19h5M18 13.5v7M14.5 17h7"/>',
  diagnostics: '<path d="M3 12h4l2.5-7 4.5 14 2.5-7H21"/>',
  keyboard: '<rect x="2.5" y="6" width="19" height="12" rx="2"/><path d="M6 10h.5M10 10h.5M13.5 10h.5M17.5 10h.5M7.5 14h9"/>',
  copy: '<rect x="9" y="9" width="11.5" height="11.5" rx="2"/><path d="M15 6V5a1.5 1.5 0 00-1.5-1.5H5A1.5 1.5 0 003.5 5v8.5A1.5 1.5 0 005 15h1"/>',
  cut: '<circle cx="6" cy="6.5" r="2.8"/><circle cx="6" cy="17.5" r="2.8"/><path d="M8.3 8.1L20 17.5M8.3 15.9L20 6.5"/>',
  duplicate:
    '<rect x="9" y="9" width="11.5" height="11.5" rx="2"/><path d="M15 6V5a1.5 1.5 0 00-1.5-1.5H5A1.5 1.5 0 003.5 5v8.5A1.5 1.5 0 005 15h1M14.75 12v5.5M12 14.75h5.5"/>',
  delete: '<path d="M20 5.5H8L2.5 12 8 18.5h12a1.5 1.5 0 001.5-1.5V7A1.5 1.5 0 0020 5.5zM11 9l6 6M17 9l-6 6"/>',
  toCanvas: '<path d="M10 5h9a2 2 0 012 2v10a2 2 0 01-2 2h-9a2 2 0 01-2-2v-2M8 9V7a2 2 0 012-2M3 12h11M11 9l3 3-3 3"/>',
  startShow: '<circle cx="12" cy="12" r="2"/><path d="M8 8a5.7 5.7 0 000 8M16 8a5.7 5.7 0 010 8M5 5a10 10 0 000 14M19 5a10 10 0 010 14"/>',
  share: '<path d="M12 15V3.5M8 7l4-4 4 4M7 11H5.5v9.5h13V11H17"/>',
  link: '<path d="M10 14a4 4 0 005.7 0l3-3a4 4 0 00-5.7-5.7l-1 1M14 10a4 4 0 00-5.7 0l-3 3A4 4 0 0011 18.7l1-1"/>',
  qr: '<rect x="3.5" y="3.5" width="7" height="7"/><rect x="13.5" y="3.5" width="7" height="7"/><rect x="3.5" y="13.5" width="7" height="7"/><path d="M13.5 13.5h3v3h-3zM20.5 13.5v3M13.5 20.5h3M20.5 20.5h.01"/>',
  endShow: '<circle cx="12" cy="12" r="9"/><rect x="9" y="9" width="6" height="6" rx="1" fill="currentColor"/>',
  focus: '<path d="M4 9V4h5M15 4h5v5M20 15v5h-5M9 20H4v-5"/>',
  close: '<path d="M6 6l12 12M18 6L6 18"/>',
  download: '<path d="M12 4v11M8 11l4 4 4-4M4.5 20h15"/>',
  newFrame: '<path d="M6 5l7 7-7 7M18 5v14"/>',
  check: '<path d="M4.5 12.5l5 5 10-11"/>',
  language: '<circle cx="12" cy="12" r="9"/><path d="M3 12h18M12 3c3.2 3.2 3.2 14.8 0 18M12 3c-3.2 3.2-3.2 14.8 0 18"/>',
} as const;

export type IconName = keyof typeof PATHS;

export function icon(name: IconName): string {
  return `<svg viewBox="0 0 24 24" width="24" height="24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true" focusable="false">${PATHS[name]}</svg>`;
}

/** A button with a pictogram (none: the caller draws its face); `label` is its aria-label and title. */
export function iconButton(label: string, name: IconName | null, onClick: () => void, cls = ''): HTMLButtonElement {
  const el = document.createElement('button');
  el.className = cls ? `icon ${cls}` : 'icon';
  if (name) el.innerHTML = icon(name);
  el.title = label;
  el.setAttribute('aria-label', label);
  el.addEventListener('click', onClick);
  return el;
}
