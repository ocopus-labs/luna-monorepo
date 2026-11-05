<script lang="ts">
  import { untrack } from 'svelte';
  import { circleRing, getMapContext, layerId, tokenColor, type MapTone } from './context';
  import { addGeoLayers, removeGeoLayers, setGeoData, setPaint, type GeoData } from './layers';
  import type { LatLng } from './config';

  /**
   * An area on the map (MAP-2): a delivery zone (`ring`), a radius band or a
   * GPS accuracy circle (`circle`). A soft fill and an outline in a token
   * colour; `label` is its text equivalent ("Delivery zone A, up to 3 km").
   */
  interface Props {
    /** A polygon's corners, in order (closed for you). */
    ring?: readonly LatLng[];
    /** Or a circle: centre and radius in metres. */
    circle?: { center: LatLng; radiusM: number };
    label: string;
    tone?: MapTone;
    /** Fill opacity, 0–1. */
    opacity?: number;
    dashed?: boolean;
  }

  let { ring, circle, label, tone = 'primary', opacity = 0.16, dashed = false }: Props = $props();

  const ctx = getMapContext();
  const source = layerId('zone');
  const fill = `${source}-fill`;
  const outline = `${source}-outline`;

  const coordinates = $derived.by((): [number, number][] => {
    if (circle) return circleRing(circle.center, Math.max(circle.radiusM, 1));
    const pts = (ring ?? []).map((p) => [p.lng, p.lat] as [number, number]);
    if (pts.length > 2) {
      const [a, z] = [pts[0]!, pts[pts.length - 1]!];
      if (a[0] !== z[0] || a[1] !== z[1]) pts.push(a);
    }
    return pts;
  });

  const data = $derived<GeoData>({
    type: 'Feature',
    properties: {},
    geometry: { type: 'Polygon', coordinates: coordinates.length > 3 ? [coordinates] : [] },
  });

  $effect(() => {
    const map = ctx.map;
    const color = untrack(() => tokenColor(ctx.host, tone));
    addGeoLayers(
      map,
      source,
      untrack(() => $state.snapshot(data)),
      [
        {
          id: fill,
          type: 'fill',
          source,
          paint: { 'fill-color': color, 'fill-opacity': opacity, 'fill-emissive-strength': 1 },
        },
        {
          id: outline,
          type: 'line',
          source,
          paint: {
            'line-color': color,
            'line-width': 2,
            // Our token colour as is: Standard's night light would dim it.
            'line-emissive-strength': 1,
            ...(dashed ? { 'line-dasharray': [2, 2] } : {}),
          },
        },
      ],
    );
    return () => removeGeoLayers(map, source, [outline, fill]);
  });

  $effect(() => setGeoData(ctx.map, source, $state.snapshot(data)));

  $effect(() => {
    void ctx.dark;
    const color = tokenColor(ctx.host, tone);
    setPaint(ctx.map, fill, { 'fill-color': color, 'fill-opacity': opacity });
    setPaint(ctx.map, outline, { 'line-color': color });
  });
</script>

<p class="sr-only">{label}</p>
