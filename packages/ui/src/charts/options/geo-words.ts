/** The VIZ-6 maps' visible lines: what was left out, and whose boundaries these are. */
import { m } from '@ocopus/i18n/messages';
import type { GeoMapName } from './geo-shape';

/** One note line: places the map hasn't got, then whatever else was left out. */
export function geoNote(unknown: readonly string[], ...rest: (string | null)[]): string | null {
  const parts = [
    unknown.length ? m.ui_chart_geo_unknown({ names: unknown.join(', ') }) : null,
    ...rest,
  ].filter((s): s is string => !!s);
  return parts.length ? parts.join(' · ') : null;
}

/** The source line every map carries (the Survey of India's boundaries). */
export function geoSource(map: GeoMapName): string {
  return map === 'world' ? m.ui_chart_geo_source_world() : m.ui_chart_geo_source_india();
}
