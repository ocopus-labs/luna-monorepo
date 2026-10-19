import { m } from '@ocopus/i18n/messages';

/**
 * Preset station colours. Stored on the station as data (`displayColor`,
 * ≤ 7 chars) and drawn from that data on the KDS and here, so they are hex
 * values rather than design tokens; each is legible on light and dark.
 * `label` is a message function: call it at render time.
 */
export const STATION_COLOURS = [
  { value: '#c2410c', label: m.settings_kds_colour_ember },
  { value: '#b45309', label: m.settings_kds_colour_turmeric },
  { value: '#4d7c0f', label: m.settings_kds_colour_leaf },
  { value: '#0f766e', label: m.settings_kds_colour_teal },
  { value: '#1d4ed8', label: m.settings_kds_colour_indigo },
  { value: '#7e22ce', label: m.settings_kds_colour_plum },
  { value: '#be123c', label: m.settings_kds_colour_rose },
  { value: '#475569', label: m.settings_kds_colour_slate },
] as const;
