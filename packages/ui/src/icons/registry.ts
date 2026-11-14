/**
 * The one place icons are chosen (Solar by 480 Design, CC BY 4.0;
 * THIRD_PARTY_NOTICES.md). Code everywhere uses a semantic name; this table
 * maps it to a Solar glyph base name. Each glyph is generated in two styles:
 * `linear` for UI chrome and `bold-duotone` for emphasis (empty states, the
 * active nav item, status and feature markers).
 *
 * Changing the icon set is a change to this file plus
 * `pnpm --filter @ocopus/ui icons:generate`, which writes only the glyphs
 * listed here into `glyphs.generated.ts` (no runtime fetch, works with SSR
 * and offline). Erasable TypeScript only: the generator imports this file
 * with Node's type stripping.
 */
export const ICON_REGISTRY = {
  // Navigation and actions
  'arrow-left': 'arrow-left',
  'arrow-right': 'arrow-right',
  'arrow-up-right': 'arrow-right-up',
  'chevron-down': 'alt-arrow-down',
  'chevron-right': 'alt-arrow-right',
  'chevron-left': 'alt-arrow-left',
  'chevrons-left': 'double-alt-arrow-left',
  'chevrons-right': 'double-alt-arrow-right',
  'sort-asc': 'sort-from-bottom-to-top',
  'sort-desc': 'sort-from-top-to-bottom',
  pin: 'pin',
  columns: 'widget',
  export: 'export',
  'chevrons-up-down': 'sort-vertical',
  close: 'close',
  plus: 'add',
  minus: 'minus',
  check: 'check',
  more: 'menu-dots',
  search: 'magnifer',
  logout: 'logout-2',
  trash: 'trash-bin-trash',
  steps: 'checklist-minimalistic',
  theme: 'moon',
  palette: 'pallete-2',
  businesses: 'shop-2',
  upload: 'upload-minimalistic',
  image: 'gallery',
  lock: 'lock-keyhole-minimalistic',
  eye: 'eye',
  'eye-off': 'eye-closed',
  bell: 'bell',
  // Call staff from the table QR (restroiq-gaps-brief §2).
  'call-staff': 'bell-ring',
  'call-waiter': 'user-hand-up',
  'call-bill': 'bill-list',
  'call-water': 'waterdrop',
  'on-my-way': 'walking',
  'bell-off': 'bell-off',
  copy: 'copy',
  download: 'download-minimalistic',
  refresh: 'refresh',
  undo: 'undo-left',
  key: 'key-minimalistic',
  mail: 'letter',
  date: 'calendar-minimalistic',
  history: 'history',

  // Catalog and data
  drag: 'hamburger-menu',
  edit: 'pen-2',
  barcode: 'code-scan',
  camera: 'camera',
  filter: 'filter',
  tag: 'tag',
  percent: 'tag-price',
  'arrow-up': 'alt-arrow-up',
  'arrow-down': 'alt-arrow-down',
  layers: 'layers-minimalistic',
  leaf: 'leaf',

  // POS
  printer: 'printer-minimalistic',
  hold: 'pause-circle',
  'user-add': 'user-plus-rounded',
  customer: 'user-rounded',
  keyboard: 'keyboard',
  qr: 'qr-code',
  cart: 'cart-large-minimalistic',
  note: 'notes',
  card: 'card-transfer',
  split: 'scissors',
  // RX-49: Operations › Alterations (tailoring tickets).
  alterations: 'ruler',
  takeaway: 'bag-4',
  favourite: 'star',
  time: 'clock-circle',
  hash: 'hashtag',
  backspace: 'backspace',
  tune: 'tuning-2',
  dish: 'plate',
  chat: 'chat-round-line',
  'wifi-off': 'wi-fi-off',
  fullscreen: 'maximize-square-minimalistic',
  share: 'share',
  // Install the app (pwa-brief §5.3): iOS Add to Home Screen, device rows.
  'add-square': 'add-square',
  smartphone: 'smartphone-2',
  monitor: 'monitor',
  cup: 'cup-hot',
  tea: 'tea-cup',
  dessert: 'donut',
  bottle: 'bottle',
  'open-orders': 'bill-list',
  shift: 'clock-circle',

  // Account area
  profile: 'user-circle',
  security: 'shield-keyhole',
  privacy: 'shield-user',
  billing: 'card-2',
  'two-factor': 'shield-check',
  'device-desktop': 'laptop-minimalistic',
  'device-phone': 'smartphone',
  'device-tablet': 'tablet',
  'device-unknown': 'monitor',
  // Printer transports (TAURI-05 / NAT-05, /device/printers)
  'printer-network': 'wi-fi-router-minimalistic',
  bluetooth: 'bluetooth',
  usb: 'usb',
  'data-export': 'database',

  // Status
  'check-circle': 'check-circle',
  'x-circle': 'close-circle',
  'minus-circle': 'minus-circle',
  pending: 'record-circle',
  info: 'info-circle',
  warning: 'danger-triangle',
  error: 'danger-circle',
  forbidden: 'forbidden-circle',
  'not-found': 'question-square',
  unreachable: 'cloud-cross',
  maintenance: 'settings-minimalistic',
  waiting: 'hourglass',

  // Domain (nav items and features)
  dashboard: 'widget',
  pos: 'card',
  orders: 'clipboard-list',
  kitchen: 'chef-hat',
  tables: 'armchair-2',
  menu: 'plate',
  inventory: 'box',
  customers: 'user-id',
  team: 'users-group-rounded',
  coupons: 'ticket-sale',
  loyalty: 'medal-ribbon-star',
  // RX-48: gift vouchers and store credit.
  gift: 'gift',
  reviews: 'star',
  campaigns: 'letter',
  payments: 'wallet',
  cash: 'banknote',
  receipts: 'bill-list',
  reports: 'document-text',
  // Finance phase C: GST return and the exports page.
  tax: 'bill-check',
  exports: 'file-download',
  analytics: 'graph-up',
  reservations: 'calendar-mark',
  scheduling: 'calendar',
  delivery: 'delivery',
  // Solar chat-round-dots, never stars or sparkles (assistant brief §4.1).
  assistant: 'chat-round-dots',
  'thumb-up': 'like',
  'thumb-down': 'dislike',
  code: 'code',
  branch: 'branching-paths-down',
  settings: 'settings',
  store: 'shop',
  dot: 'record',
  // Team, time clock and attendance (PRD 11)
  'clock-in': 'play-circle',
  'clock-out': 'stop-circle',
  attendance: 'clipboard-check',
  permission: 'shield-check',
  suspend: 'user-block-rounded',
  reactivate: 'user-check-rounded',
  'leave-business': 'logout-3',
  invite: 'letter',
  // Rota and leave (PRD 11 phase C)
  rota: 'calendar-mark',
  leave: 'sun-fog',
  template: 'layers-minimalistic',
  'copy-week': 'copy',
  // Orders and the kitchen display (PRD 04)
  'sound-on': 'volume-loud',
  'sound-off': 'volume-cross',
  'all-day': 'list-check',
  transfer: 'transfer-horizontal',
  merge: 'branching-paths-up',
  start: 'play',
  late: 'alarm',
  stopwatch: 'stopwatch',
  'exit-fullscreen': 'minimize-square',
  /** The public order board (`/display/:slug`) and its settings section. */
  'order-board': 'monitor',
  refund: 'reply',
  light: 'sun-2',
  'text-size': 'text-field',
  served: 'plate',
  approval: 'clipboard-check',
  // Finance: expenses (finance-brief §5.3)
  repeat: 'repeat',
  'stop-repeat': 'stop-circle',
  'nav-menu': 'hamburger-menu',
  // Tables, reservations and waitlist (tables-brief §12)
  'floor-plan': 'map',
  'layout-edit': 'ruler-pen',
  'walk-in': 'user-check-rounded',
  rotate: 'restart',
  party: 'users-group-rounded',
  list: 'list',
  timeline: 'sort-by-time',
  link: 'link',
  'rail-fold': 'sidebar-minimalistic',
  'calendar-add': 'calendar-add',
  phone: 'phone',
  seat: 'chair',
  // Online ordering (PRD 06)
  'map-point': 'map-point',
  locate: 'gps',
  // Maps (maps-plan MAP-1)
  map: 'map',
  // Campaigns (PRD 10)
  send: 'plain',
  audience: 'users-group-two-rounded',
  stop: 'stop-circle',
  surprise: 'magic-stick',
  cooking: 'chef-hat',
  'on-the-way': 'bicycling',
  'order-placed': 'bill-list',
  home: 'home-2',
  // Coupons (customers-brief §5.5)
  archive: 'archive-minimalistic',
  unarchive: 'archive-up-minimlistic',
  // Daily summary (restroiq-gaps-brief §1.8)
  notifications: 'bell',
  messages: 'chat-round-dots',
  // Books (RX-30): the nav entry and its states.
  books: 'notebook-minimalistic',
  // Help & support (CQ-10): the menu, More sheet and settings rail rows.
  help: 'question-square',
} as const;

export type IconName = keyof typeof ICON_REGISTRY;
export type IconVariant = 'linear' | 'duotone';

export const ICON_STYLE_SUFFIX: Readonly<Record<IconVariant, string>> = {
  linear: 'linear',
  duotone: 'bold-duotone',
};
