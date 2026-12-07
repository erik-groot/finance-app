// Inline line icons: 24×24 grid, stroke 1.75 (set on the <svg>), round caps, currentColor (DESIGN.md §7).
// Decorative by default (aria-hidden). A definition is either one path ("M…", stroked) or inner SVG
// markup ("<…>") for icons that need circles, rects or a filled part. Artwork follows
// design/mockups/final/sprite.svg; older names stay as aliases so existing views keep working.
import type { JSX } from 'preact';

const house = '<path d="M3.5 10.2 12 3.5l8.5 6.7"/><path d="M5.5 8.8V19a1.5 1.5 0 0 0 1.5 1.5h3v-5.5h4v5.5h3a1.5 1.5 0 0 0 1.5-1.5V8.8"/>';
const wallet = '<path d="M18.5 7.5V5.8a1.8 1.8 0 0 0-2.2-1.7L5 6.6A2 2 0 0 0 3.5 8.5"/><rect x="3.5" y="7.5" width="17" height="12.5" rx="2.5"/><path d="M20.5 11.5h-3.2a2 2 0 0 0 0 4h3.2"/>';
const arrowsLeftRight = '<path d="M7.5 3.5 4 7l3.5 3.5"/><path d="M4 7h15"/><path d="m16.5 13.5 3.5 3.5-3.5 3.5"/><path d="M20 17H5"/>';
const chartBar = '<path d="M4 4v14.5A1.5 1.5 0 0 0 5.5 20H20"/><path d="M8.5 16v-4"/><path d="M12.5 16V8"/><path d="M16.5 16v-6"/>';
const ellipsisCircle = '<circle cx="12" cy="12" r="8.5"/><circle cx="8.2" cy="12" r=".7" fill="currentColor"/><circle cx="12" cy="12" r=".7" fill="currentColor"/><circle cx="15.8" cy="12" r=".7" fill="currentColor"/>';
const ellipsis = '<circle cx="5.5" cy="12" r="1.1" fill="currentColor"/><circle cx="12" cy="12" r="1.1" fill="currentColor"/><circle cx="18.5" cy="12" r="1.1" fill="currentColor"/>';
const eye = '<path d="M2.5 12.3a.9.9 0 0 1 0-.6C4 7.9 7.7 5.5 12 5.5s8 2.4 9.5 6.2a.9.9 0 0 1 0 .6C20 16.1 16.3 18.5 12 18.5s-8-2.4-9.5-6.2z"/><circle cx="12" cy="12" r="3"/>';
const eyeOff = '<path d="M9.9 5.8A10 10 0 0 1 12 5.5c4.3 0 8 2.4 9.5 6.2a.9.9 0 0 1 0 .6 10.6 10.6 0 0 1-2.2 3.3"/><path d="M14.1 14.2a3 3 0 0 1-4.3-4.3"/><path d="M17 17a10.4 10.4 0 0 1-5 1.5c-4.3 0-8-2.4-9.5-6.2a.9.9 0 0 1 0-.6A10.6 10.6 0 0 1 6.9 7"/><path d="m3.5 3.5 17 17"/>';
const chevronLeft = 'm14.5 6-6 6 6 6';
const chevronRight = 'm9.5 6 6 6-6 6';
const chevronDown = 'm6 9.5 6 6 6-6';
const chevronUp = 'm6 14.5 6-6 6 6';
const alert = '<path d="M10.3 4.3 3 17a2 2 0 0 0 1.7 3h14.6A2 2 0 0 0 21 17L13.7 4.3a2 2 0 0 0-3.4 0z"/><path d="M12 9.5v4"/><path d="M12 17h.01"/>';
const info = '<circle cx="12" cy="12" r="8.5"/><path d="M12 16v-4.5"/><path d="M12 8h.01"/>';
const minusCircle = '<circle cx="12" cy="12" r="8.5"/><path d="M8 12h8"/>';
const checkCircle = '<circle cx="12" cy="12" r="8.5"/><path d="m8.2 12.3 2.6 2.6 5-5.2"/>';
/** Partial ring ("still needed"): circle with a filled quarter, always paired with amber. */
const ring = '<circle cx="12" cy="12" r="8.5"/><path d="M12 12V5.2A6.8 6.8 0 0 1 18.8 12z" fill="currentColor" stroke="none"/>';
const bolt = 'M13 3 4.5 13.5H12L11 21l8.5-10.5H12z';
const card = '<rect x="3" y="5.5" width="18" height="13" rx="2.5"/><path d="M3 10h18"/><path d="M7 14.5h3"/>';
const piggyBank = '<path d="M18.5 6.5c-1.3 0-2.4.8-2.8 1.7A9 9 0 0 0 12.5 7.6C8 7.6 5 10.2 5 13.4c0 1.7.9 3.2 2.3 4.2V20h3v-1.5h3.4V20h3v-2.6c.9-.6 1.6-1.4 2-2.4H20v-3.5h-1.4a5 5 0 0 0-1-1.9z"/><path d="M5 12.2c-1.2-.1-2-1-2-2.2"/><path d="M15.5 11.2h.01"/>';
const landmark = '<path d="M3.5 9.5 12 4.5l8.5 5"/><path d="M5.5 10v7.5"/><path d="M10 10v7.5"/><path d="M14 10v7.5"/><path d="M18.5 10v7.5"/><path d="M3.5 20h17"/>';
const trayIn = '<path d="M12 3.5v10"/><path d="m7.5 9.5 4.5 4.5 4.5-4.5"/><path d="M4 15v3a2.5 2.5 0 0 0 2.5 2.5h11A2.5 2.5 0 0 0 20 18v-3"/>';
const upload = '<path d="M12 14.5v-11"/><path d="M7.5 8 12 3.5 16.5 8"/><path d="M4 15v3a2.5 2.5 0 0 0 2.5 2.5h11A2.5 2.5 0 0 0 20 18v-3"/>';
const calendar = '<rect x="3.5" y="5" width="17" height="15.5" rx="2.5"/><path d="M3.5 10h17"/><path d="M8 3v4"/><path d="M16 3v4"/>';
const tag = '<path d="M3.5 11.8V5a1.5 1.5 0 0 1 1.5-1.5h6.8a1.5 1.5 0 0 1 1.1.4l7.4 7.4a1.5 1.5 0 0 1 0 2.1l-6.9 6.9a1.5 1.5 0 0 1-2.1 0l-7.4-7.4a1.5 1.5 0 0 1-.4-1.1z"/><circle cx="8.3" cy="8.3" r="1.2"/>';
const split = '<path d="M12 20.5V13L5.5 6.5"/><path d="m12 13 6.5-6.5"/><path d="M5 10.5V6h4.5"/><path d="M19 10.5V6h-4.5"/>';
const note = '<path d="M14.5 3.5H7a2 2 0 0 0-2 2v13a2 2 0 0 0 2 2h10a2 2 0 0 0 2-2V8z"/><path d="M14.5 3.5V8H19"/><path d="M8.5 12.5h7"/><path d="M8.5 16h5"/>';
const rules = '<path d="M11 6.5h9"/><path d="M11 12h9"/><path d="M11 17.5h9"/><path d="m3.8 6.6 1.4 1.4 2.6-2.8"/><path d="m3.8 12.1 1.4 1.4 2.6-2.8"/><path d="m3.8 17.6 1.4 1.4 2.6-2.8"/>';
const link = '<path d="M10 14a4 4 0 0 0 5.7 0l3-3A4 4 0 0 0 13 5.3l-1 1"/><path d="M14 10a4 4 0 0 0-5.7 0l-3 3a4 4 0 0 0 5.7 5.7l1-1"/>';
const sliders = '<path d="M4 7h9"/><path d="M17 7h3"/><circle cx="15" cy="7" r="2"/><path d="M4 17h3"/><path d="M11 17h9"/><circle cx="9" cy="17" r="2"/>';
const contrast = '<circle cx="12" cy="12" r="8.5"/><path d="M12 3.5a8.5 8.5 0 0 1 0 17z" fill="currentColor" stroke="none"/>';
const database = '<ellipse cx="12" cy="6" rx="7.5" ry="2.5"/><path d="M4.5 6v12c0 1.4 3.4 2.5 7.5 2.5s7.5-1.1 7.5-2.5V6"/><path d="M4.5 12c0 1.4 3.4 2.5 7.5 2.5s7.5-1.1 7.5-2.5"/>';
const search = '<circle cx="11" cy="11" r="6.5"/><path d="m16 16 4 4"/>';
const clock = '<circle cx="12" cy="12" r="8.5"/><path d="M12 7.5V12l3 2"/>';
const refresh = '<path d="M19.5 12a7.5 7.5 0 1 1-2.2-5.3"/><path d="M19.5 4.5v4h-4"/>';
const lock = '<rect x="5" y="10.5" width="14" height="10" rx="2.5"/><path d="M8 10.5V8a4 4 0 0 1 8 0v2.5"/>';
const trash = '<path d="M4.5 6.5h15"/><path d="M9.5 6.5v-2h5v2"/><path d="m6.5 6.5 1 13a1.5 1.5 0 0 0 1.5 1.5h6a1.5 1.5 0 0 0 1.5-1.5l1-13"/><path d="M10.2 10.5v6"/><path d="M13.8 10.5v6"/>';
const list = '<path d="M9 7h11"/><path d="M9 12h11"/><path d="M9 17h11"/><circle cx="4.8" cy="7" r=".9" fill="currentColor"/><circle cx="4.8" cy="12" r=".9" fill="currentColor"/><circle cx="4.8" cy="17" r=".9" fill="currentColor"/>';
const history = '<path d="M4.5 12a7.5 7.5 0 1 0 2.2-5.3"/><path d="M4.5 4.5v4h4"/><path d="M12 8v4.2l2.8 1.8"/>';
const avg = '<path d="M4 4v14.5A1.5 1.5 0 0 0 5.5 20H20"/><path d="M8.5 16.5v-3"/><path d="M12.5 16.5v-9"/><path d="M16.5 16.5v-6"/><path d="M7 10.5h13" stroke-dasharray=".01 3"/>';
const x = '<path d="m6.5 6.5 11 11"/><path d="m17.5 6.5-11 11"/>';
const plus = '<path d="M12 5v14"/><path d="M5 12h14"/>';
const undo = '<path d="M8.5 13.5 4 9l4.5-4.5"/><path d="M4 9h10.5a5.5 5.5 0 0 1 0 11H11"/>';
const redo = '<path d="M15.5 13.5 20 9l-4.5-4.5"/><path d="M20 9H9.5a5.5 5.5 0 0 0 0 11H13"/>';
const check = 'M5 12.5 9.5 17 19 7.5';
const trend = '<path d="M3.5 17 9 11.5l3.5 3.5 8-8"/><path d="M15 7h5.5v5.5"/>';

const ICONS = {
  // tabs (DESIGN.md §7)
  house, wallet, arrowsLeftRight, chartBar, ellipsisCircle,
  // toolbar
  eye, eyeOff, ellipsis,
  // chevrons and arrows
  chevronLeft, chevronRight, chevronDown, chevronUp,
  arrowDownRight: '<path d="m7 7 10 10"/><path d="M17 8.5V17H8.5"/>',
  arrowUpRight: '<path d="M7 17 17 7"/><path d="M8.5 7H17v8.5"/>',
  arrowsLeftRightH: '<path d="M16.5 4.5 20 8l-3.5 3.5"/><path d="M20 8H6"/><path d="M7.5 12.5 4 16l3.5 3.5"/><path d="M4 16h14"/>',
  arrowUp: 'M12 19V5M6 11l6-6 6 6',
  arrowDown: 'M12 5v14M6 13l6 6 6-6',
  trend,
  // status (always paired with a colour and a word)
  alert, info, minusCircle, checkCircle, ring, partialRing: ring, check, bolt, clock,
  // objects
  card, piggyBank, landmark, trayIn, upload, calendar, tag, split, note, rules, link, sliders, contrast,
  database, search, refresh, lock, trash, list, history, avg,
  download: '<path d="M12 3.5v11"/><path d="m7.5 10 4.5 4.5 4.5-4.5"/><path d="M4 15v3a2.5 2.5 0 0 0 2.5 2.5h11A2.5 2.5 0 0 0 20 18v-3"/>',
  file: '<path d="M14 3.5H7a2 2 0 0 0-2 2v13a2 2 0 0 0 2 2h10a2 2 0 0 0 2-2V8.5z"/><path d="M14 3.5v5h5"/>',
  folder: '<path d="M3.5 7a2 2 0 0 1 2-2h4l2 2.5h7a2 2 0 0 1 2 2V18a2 2 0 0 1-2 2h-13a2 2 0 0 1-2-2z"/>',
  layers: '<path d="M12 3.5 3 8.5l9 5 9-5z"/><path d="m3 15.5 9 5 9-5"/>',
  user: '<circle cx="12" cy="8" r="4"/><path d="M4.5 20.5a7.5 7.5 0 0 1 15 0"/>',
  copy: '<rect x="8.5" y="8.5" width="11" height="12" rx="2"/><path d="M15.5 8.5V5.5a2 2 0 0 0-2-2h-7a2 2 0 0 0-2 2v8a2 2 0 0 0 2 2h2"/>',
  external: '<path d="M14 4h6v6"/><path d="M20 4l-9 9"/><path d="M18 14v4.5a1.5 1.5 0 0 1-1.5 1.5h-11A1.5 1.5 0 0 1 4 18.5v-11A1.5 1.5 0 0 1 5.5 6H10"/>',
  cloudOff: 'M3 3l18 18M8 6.3A6 6 0 0 1 17.7 10H18a4 4 0 0 1 2.4 7.2M17 19H7a5 5 0 0 1-1.6-9.7',
  filter: sliders,
  edit: '<path d="M4 20h4L19 9l-4-4L4 16z"/><path d="m13.5 6.5 4 4"/>',
  coins: 'M9 13a6 3 0 1 0 0-.01zM3 13v4c0 1.7 2.7 3 6 3s6-1.3 6-3v-4M9 4c3.3 0 6 1.3 6 3M15 7v4M15 7c0-1.7 2.7-3 6-3M21 4v8c0 1.4-1.8 2.5-4.3 2.9',
  coinStack: 'M5 6a7 3 0 1 0 14 0a7 3 0 1 0-14 0zM5 6v4c0 1.66 3.13 3 7 3s7-1.34 7-3V6M5 10v4c0 1.66 3.13 3 7 3s7-1.34 7-3v-4M5 14v4c0 1.66 3.13 3 7 3s7-1.34 7-3v-4',
  sparkle: 'M12 3v4M12 17v4M3 12h4M17 12h4M6 6l2.5 2.5M15.5 15.5 18 18M6 18l2.5-2.5M15.5 8.5 18 6',
  settings: 'M12 15a3 3 0 1 0 0-6 3 3 0 0 0 0 6zM19.4 15a1.7 1.7 0 0 0 .3 1.8l.1.1a2 2 0 1 1-2.8 2.8l-.1-.1a1.7 1.7 0 0 0-1.8-.3 1.7 1.7 0 0 0-1 1.5V21a2 2 0 1 1-4 0v-.1a1.7 1.7 0 0 0-1.1-1.5 1.7 1.7 0 0 0-1.8.3l-.1.1a2 2 0 1 1-2.8-2.8l.1-.1a1.7 1.7 0 0 0 .3-1.8 1.7 1.7 0 0 0-1.5-1H3a2 2 0 1 1 0-4h.1a1.7 1.7 0 0 0 1.5-1.1 1.7 1.7 0 0 0-.3-1.8l-.1-.1a2 2 0 1 1 2.8-2.8l.1.1a1.7 1.7 0 0 0 1.8.3H9a1.7 1.7 0 0 0 1-1.5V3a2 2 0 1 1 4 0v.1a1.7 1.7 0 0 0 1 1.5 1.7 1.7 0 0 0 1.8-.3l.1-.1a2 2 0 1 1 2.8 2.8l-.1.1a1.7 1.7 0 0 0-.3 1.8V9a1.7 1.7 0 0 0 1.5 1H21a2 2 0 1 1 0 4h-.1a1.7 1.7 0 0 0-1.5 1z',
  repeat: '<path d="m17 3.5 3 3-3 3"/><path d="M4 11.5v-1a4 4 0 0 1 4-4h12"/><path d="m7 20.5-3-3 3-3"/><path d="M20 12.5v1a4 4 0 0 1-4 4H4"/>',
  snooze: 'M20 14.5A8 8 0 0 1 9.5 4a8 8 0 1 0 10.5 10.5z',
  pie: '<path d="M12 3.5a8.5 8.5 0 1 0 8.5 8.5H12z"/><path d="M15 3a8.5 8.5 0 0 1 6 6h-6z"/>',
  target: '<circle cx="12" cy="12" r="8.5"/><circle cx="12" cy="12" r="4.5"/><path d="M12 12h.01"/>',
  wand: 'M4 20 15 9M14 3v3M19 5l-2 2M21 10h-3M9 4l1.5 1.5',
  x, plus, undo, redo,
  // aliases kept for existing views (same artwork as the new names)
  home: house,
  envelope: wallet,          // Budget is a wallet, never an envelope (DESIGN.md §7)
  chart: chartBar,
  swap: arrowsLeftRight,
  more: ellipsisCircle,
  dots: '<circle cx="12" cy="5.5" r="1.1" fill="currentColor"/><circle cx="12" cy="12" r="1.1" fill="currentColor"/><circle cx="12" cy="18.5" r="1.1" fill="currentColor"/>',
  back: chevronLeft,
  bank: landmark,
  piggy: piggyBank,
  zap: bolt,
} satisfies Record<string, string>;

export type IconName = keyof typeof ICONS;

/** All icon names (for galleries and tests). */
export const ICON_NAMES = Object.keys(ICONS) as IconName[];

export function Icon(props: { name: IconName; size?: number; class?: string; label?: string; strokeWidth?: number }): JSX.Element {
  const size = props.size ?? 20;
  const def: string = ICONS[props.name] ?? ICONS.info;
  const markup = def.startsWith('<');
  return (
    <svg
      class={`icon i${props.class ? ` ${props.class}` : ''}`}
      width={size}
      height={size}
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      stroke-width={props.strokeWidth ?? 1.75}
      stroke-linecap="round"
      stroke-linejoin="round"
      aria-hidden={props.label ? undefined : 'true'}
      role={props.label ? 'img' : undefined}
      aria-label={props.label}
      focusable="false"
      dangerouslySetInnerHTML={markup ? { __html: def } : undefined}
    >
      {markup ? null : <path d={def} />}
    </svg>
  );
}
