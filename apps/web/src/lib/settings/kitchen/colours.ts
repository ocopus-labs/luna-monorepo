/**
 * Preset station colours. Stored on the station as data (`displayColor`,
 * ≤ 7 chars) and drawn from that data on the KDS and here, so they are hex
 * values rather than design tokens; each is legible on light and dark.
 */
export const STATION_COLOURS = [
  { value: '#c2410c', label: 'Ember' },
  { value: '#b45309', label: 'Turmeric' },
  { value: '#4d7c0f', label: 'Leaf' },
  { value: '#0f766e', label: 'Teal' },
  { value: '#1d4ed8', label: 'Indigo' },
  { value: '#7e22ce', label: 'Plum' },
  { value: '#be123c', label: 'Rose' },
  { value: '#475569', label: 'Slate' },
] as const;
