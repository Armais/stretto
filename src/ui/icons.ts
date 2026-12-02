// Iconos de la interfaz, dibujados en SVG (no con emoji ni símbolos de texto: iOS los pinta
// como emoji y cada sistema con otra fuente). Trazo con el color del texto.

const svg = (body: string, fill = false): string =>
  `<svg class="ic" viewBox="0 0 24 24" aria-hidden="true"${fill ? ' fill="currentColor"' : ' fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"'}>${body}</svg>`;

export const ICONS = {
  play: svg('<path d="M8 5.5v13l10.5-6.5z"/>', true),
  lock: svg('<rect x="5" y="11" width="14" height="10" rx="2"/><path d="M8 11V8a4 4 0 0 1 8 0v3"/>'),
  unlock: svg('<rect x="5" y="11" width="14" height="10" rx="2"/><path d="M8 11V8a4 4 0 0 1 7.6-1.7"/>'),
  back: svg('<path d="M15 5l-7 7 7 7"/>'),
  sliders: svg('<path d="M4 7h9M17 7h3M4 17h3M11 17h9"/><circle cx="15" cy="7" r="2"/><circle cx="9" cy="17" r="2"/>'),
  trophy: svg('<path d="M8 4h8v5a4 4 0 0 1-8 0z"/><path d="M8 6H5.5a2.5 2.5 0 0 0 2.6 4M16 6h2.5a2.5 2.5 0 0 1-2.6 4M12 13v4M8.5 20h7"/>'),
  help: svg('<circle cx="12" cy="12" r="9"/><path d="M9.6 9.4a2.5 2.5 0 1 1 3.4 2.4c-.6.3-1 .8-1 1.5v.6"/><path d="M12 17h.01"/>'),
  restart: svg('<path d="M4.5 12a7.5 7.5 0 1 0 2.2-5.3"/><path d="M4.5 4.5v4h4"/>'),
  next: svg('<path d="M5 12h13M13 6l6 6-6 6"/>'),
  home: svg('<path d="M4 11l8-7 8 7"/><path d="M6 10v10h12V10"/>'),
  star: svg('<path d="M12 3.5l2.6 5.3 5.9.9-4.3 4.1 1 5.8-5.2-2.7-5.2 2.7 1-5.8-4.3-4.1 5.9-.9z"/>', true),
  globe: svg('<circle cx="12" cy="12" r="9"/><path d="M3 12h18M12 3a14 14 0 0 1 0 18M12 3a14 14 0 0 0 0 18"/>'),
  offline: svg('<path d="M3 3l18 18"/><path d="M8.5 16.4a5 5 0 0 1 7 0M5 12.9a10 10 0 0 1 4.2-2.5M19 12.9a10 10 0 0 0-2.6-1.9M2 9.4a15 15 0 0 1 4.4-2.7M22 9.4A15 15 0 0 0 10.7 5.5"/><path d="M12 20h.01"/>'),
  /** Cruceta del mando. */
  dpad: svg('<path d="M9 3h6v6h6v6h-6v6H9v-6H3V9h6z"/>'),
  /** Stick del mando. */
  stick: svg('<circle cx="12" cy="12" r="8"/><circle cx="12" cy="12" r="3.5" fill="currentColor"/>'),
  /** Flecha llena para los botones táctiles; cada uno la gira. */
  arrow: svg('<path d="M7 4.5L19.5 12 7 19.5z"/>', true),
};
