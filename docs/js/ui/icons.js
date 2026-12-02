// Иконки (inline SVG). Это статичные доверенные строки — пользовательский ввод сюда не попадает.

const stroke = 'fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round"';

export const ICONS = {
  eye: `<svg viewBox="0 0 24 24" ${stroke}><path d="M2.5 12S6 5.5 12 5.5 21.5 12 21.5 12 18 18.5 12 18.5 2.5 12 2.5 12Z"/><circle cx="12" cy="12" r="3"/></svg>`,
  eyeOff: `<svg viewBox="0 0 24 24" ${stroke}><path d="M4 4l16 16"/><path d="M9.9 5.8A9.6 9.6 0 0 1 12 5.5c6 0 9.5 6.5 9.5 6.5a16 16 0 0 1-2.9 3.7M6.3 7.4A16.300 16.300 0 0 0 2.500 12S6 18.500 12 18.500a9.300 9.300 0 0 0 4-.9"/><path d="M9.900 9.900a3 3 0 0 0 4.200 4.200"/></svg>`,
  check: `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="3.4" stroke-linecap="round" stroke-linejoin="round"><path d="M5 12.5l4.500 4.500L19 7.500"/></svg>`,
  logout: `<svg viewBox="0 0 24 24" ${stroke}><path d="M14 4h4a2 2 0 0 1 2 2v12a2 2 0 0 1-2 2h-4"/><path d="M10 16l-4-4 4-4"/><path d="M6 12h9"/></svg>`,
  soundOn: `<svg viewBox="0 0 24 24" ${stroke}><path d="M4 9.500v5h3.500L12 18.500v-13L7.500 9.500H4Z"/><path d="M15.500 9a4 4 0 0 1 0 6"/><path d="M18 6.500a7.500 7.500 0 0 1 0 11"/></svg>`,
  soundOff: `<svg viewBox="0 0 24 24" ${stroke}><path d="M4 9.500v5h3.500L12 18.500v-13L7.500 9.500H4Z"/><path d="M16 9.500l5 5M21 9.500l-5 5"/></svg>`,
  paw: `<svg viewBox="0 0 24 24" fill="currentColor"><ellipse cx="5.200" cy="10.400" rx="2.100" ry="2.700" transform="rotate(-18 5.200 10.400)"/><ellipse cx="9.400" cy="6" rx="2.200" ry="2.900" transform="rotate(-6 9.400 6)"/><ellipse cx="14.600" cy="6" rx="2.200" ry="2.900" transform="rotate(6 14.600 6)"/><ellipse cx="18.800" cy="10.400" rx="2.100" ry="2.700" transform="rotate(18 18.800 10.400)"/><path d="M12 11.200c-3 0-5.800 3.100-5.800 5.800 0 2 1.700 2.800 3.300 2.400 1-.3 1.700-.6 2.500-.6s1.500.3 2.500.6c1.600.4 3.300-.4 3.300-2.400 0-2.700-2.800-5.800-5.800-5.800Z"/></svg>`,
  star: `<svg viewBox="0 0 24 24" fill="currentColor"><path d="M12 2.300c.6 0 1.100.3 1.400.9l2.300 4.800 5.200.7c1.300.2 1.800 1.800.9 2.700l-3.800 3.700.9 5.200c.2 1.300-1.100 2.300-2.300 1.700L12 19.500 7.400 22c-1.200.600-2.500-.4-2.300-1.700l.9-5.200-3.800-3.700c-.9-.9-.4-2.500.9-2.700l5.200-.7 2.300-4.800c.3-.6.8-.9 1.400-.9Z"/></svg>`,
  refresh: `<svg viewBox="0 0 24 24" ${stroke}><path d="M20 12a8 8 0 1 1-2.600-5.900"/><path d="M20 4.500v4.200h-4.200"/></svg>`,
  swap: `<svg viewBox="0 0 24 24" ${stroke}><path d="M4 8h14l-3.500-3.500"/><path d="M20 16H6l3.500 3.500"/></svg>`,
  lock: `<svg viewBox="0 0 24 24" ${stroke}><rect x="5" y="10.500" width="14" height="10" rx="3"/><path d="M8 10.500V8a4 4 0 0 1 8 0v2.500"/></svg>`,
  arrow: `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="3" stroke-linecap="round" stroke-linejoin="round"><path d="M4 12h15"/><path d="M13.500 6l6 6-6 6"/></svg>`,
  heart: `<svg viewBox="0 0 24 24" fill="currentColor"><path d="M12 21.200c-.4 0-.8-.1-1.100-.4C6.300 17.200 2.500 13.900 2.500 9.400 2.500 6.300 4.900 4 7.800 4c1.700 0 3.200.8 4.200 2.100C13 4.800 14.500 4 16.200 4c2.900 0 5.300 2.300 5.300 5.400 0 4.500-3.800 7.800-8.400 11.400-.3.300-.7.400-1.100.4Z"/></svg>`,
  gear: `<svg viewBox="0 0 24 24" ${stroke}><path d="M9.6 5.2 L10.2 2.6 L13.8 2.6 L14.4 5.2 L15.1 5.5 L17.4 4.1 L19.9 6.6 L18.5 8.9 L18.8 9.6 L21.4 10.2 L21.4 13.8 L18.8 14.4 L18.5 15.1 L19.9 17.4 L17.4 19.9 L15.1 18.5 L14.4 18.8 L13.8 21.4 L10.2 21.4 L9.6 18.8 L8.9 18.5 L6.6 19.9 L4.1 17.4 L5.5 15.1 L5.2 14.4 L2.6 13.8 L2.6 10.2 L5.2 9.6 L5.5 8.9 L4.1 6.6 L6.6 4.1 L8.9 5.5Z"/><circle cx="12" cy="12" r="3"/></svg>`,
  plus: `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="3" stroke-linecap="round"><path d="M12 5v14M5 12h14"/></svg>`,
  cross: `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="3" stroke-linecap="round"><path d="M6 6l12 12M18 6L6 18"/></svg>`,
  image: `<svg viewBox="0 0 24 24" ${stroke}><rect x="3" y="4.500" width="18" height="15" rx="3"/><circle cx="8.500" cy="10" r="1.700"/><path d="M4 17l4.500-4.500 3.500 3.500 3-3 5 5"/></svg>`,
  key: `<svg viewBox="0 0 24 24" ${stroke}><circle cx="8" cy="15" r="4.500"/><path d="M11.300 11.700 20 3"/><path d="M16 7l3 3"/></svg>`,
  download: `<svg viewBox="0 0 24 24" ${stroke}><path d="M12 4v11"/><path d="M7.500 11l4.500 4.500 4.500-4.500"/><path d="M5 19.500h14"/></svg>`,
  trash: `<svg viewBox="0 0 24 24" ${stroke}><path d="M4.500 7h15"/><path d="M9.500 7V4.500h5V7"/><path d="M6.500 7l1 12.500h9l1-12.500"/></svg>`,
  external: `<svg viewBox="0 0 24 24" ${stroke}><path d="M14 5h5v5"/><path d="M19 5l-8 8"/><path d="M18 14v4a2 2 0 0 1-2 2H6a2 2 0 0 1-2-2V8a2 2 0 0 1 2-2h4"/></svg>`,
};
