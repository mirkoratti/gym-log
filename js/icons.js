// Inline SVG icons, 24x24, drawn with currentColor: no font or network needed.

const ICONS = {
  // tab bar
  allena: '<path d="M6.5 5.5v13M17.5 5.5v13M2.5 9v6M21.5 9v6M6.5 12h11"/>',
  storico: '<path d="M5 20v-6M12 20V10M19 20V4"/>',
  impostazioni: '<path d="M4 7h8M18 7h2M4 17h2M12 17h8"/><circle cx="15" cy="7" r="2.6"/><circle cx="9" cy="17" r="2.6"/>',
  panoramica: '<path d="M4 4h7v7H4zM15 4h5v4h-5zM15 12h5v8h-5zM4 15h7v5H4z"/>',
  // session
  list: '<path d="M9 6h11M9 12h11M9 18h11"/><circle cx="4.5" cy="6" r="1.2" fill="currentColor" stroke="none"/><circle cx="4.5" cy="12" r="1.2" fill="currentColor" stroke="none"/><circle cx="4.5" cy="18" r="1.2" fill="currentColor" stroke="none"/>',
  timer: '<circle cx="12" cy="13.5" r="7.5"/><path d="M12 9.5v4l2.5 2M9.5 2.5h5"/>',
  chevron: '<path d="M6 9l6 6 6-6"/>',
  total: '<circle cx="12" cy="12" r="8.5"/><path d="M12 7.5V12h4"/>',
  // history and settings
  back: '<path d="M15 5l-7 7 7 7"/>',
  next: '<path d="M9 5l7 7-7 7"/>',
  more: '<circle cx="5" cy="12" r="1.7" fill="currentColor" stroke="none"/><circle cx="12" cy="12" r="1.7" fill="currentColor" stroke="none"/><circle cx="19" cy="12" r="1.7" fill="currentColor" stroke="none"/>',
  check: '<path d="M5 12.5l4.5 4.5L19 7.5"/>',
  trophy: '<path d="M8 4h8v6a4 4 0 0 1-8 0zM8 6H4.5v1.5A3 3 0 0 0 8 10.4M16 6h3.5v1.5a3 3 0 0 1-3.5 2.9M12 14v3.5M8.5 20.5h7M9.5 20.5c0-2 1-3 2.5-3s2.5 1 2.5 3"/>',
  search: '<circle cx="11" cy="11" r="6.5"/><path d="M16 16l4.5 4.5"/>',
  target: '<circle cx="12" cy="12" r="8.5"/><circle cx="12" cy="12" r="4.2"/><circle cx="12" cy="12" r="1" fill="currentColor" stroke="none"/>',
  sheet: '<path d="M6 3.5h12v17H6zM9 8h6M9 12h6M9 16h3.5"/>',
  pin: '<path d="M12 21c4.5-5 6.5-8.2 6.5-11a6.5 6.5 0 0 0-13 0c0 2.8 2 6 6.5 11z"/><circle cx="12" cy="10" r="2.3"/>',
  save: '<path d="M12 15V4M7.5 8L12 3.5 16.5 8M4.5 14v5.5h15V14"/>',
  load: '<path d="M12 4v11M7.5 11l4.5 4.5 4.5-4.5M4.5 16v3.5h15V16"/>',
  table: '<path d="M4 5h16v14H4zM4 10h16M4 14.5h16M10 5v14"/>',
  shield: '<path d="M12 3.5l7 2.5v5.5c0 4.3-2.9 7.4-7 9-4.1-1.6-7-4.7-7-9V6z"/>',
};

export function icon(name, size = 22) {
  const t = document.createElement('template');
  t.innerHTML = `<svg width="${size}" height="${size}" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${ICONS[name]}</svg>`;
  return t.content.firstChild;
}
