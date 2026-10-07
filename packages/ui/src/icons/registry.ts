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
  businesses: 'shop-2',
  upload: 'upload-minimalistic',
  image: 'gallery',
  lock: 'lock-keyhole-minimalistic',
  eye: 'eye',
  'eye-off': 'eye-closed',
  bell: 'bell',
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
  reviews: 'star',
  campaigns: 'letter',
  payments: 'wallet',
  cash: 'banknote',
  receipts: 'bill-list',
  reports: 'document-text',
  analytics: 'graph-up',
  reservations: 'calendar-mark',
  scheduling: 'calendar',
  delivery: 'delivery',
  assistant: 'stars',
  settings: 'settings',
  store: 'shop',
  dot: 'record',
} as const;

export type IconName = keyof typeof ICON_REGISTRY;
export type IconVariant = 'linear' | 'duotone';

export const ICON_STYLE_SUFFIX: Readonly<Record<IconVariant, string>> = {
  linear: 'linear',
  duotone: 'bold-duotone',
};
