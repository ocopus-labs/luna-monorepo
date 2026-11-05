<script lang="ts">
  import { untrack } from 'svelte';
  import { getMapContext, layerId, tokenColor, type MapTone } from './context';
  import { addGeoLayers, removeGeoLayers, setGeoData, setPaint, type GeoData } from './layers';
  import type { LatLng } from './config';

  /**
   * A route on the map (MAP-2; MAP-5 tracking draws the rider's way): a line
   * in a token colour over a casing in the page background, so it reads on
   * both basemaps. `label` is its text equivalent ("Route to the outlet,
   * 2.4 km"), read with the map.
   */
  interface Props {
    path: readonly LatLng[];
    label: string;
    tone?: MapTone;
    /** Line width in CSS pixels. */
    width?: number;
    dashed?: boolean;
  }

  let { path, label, tone = 'primary', width = 5, dashed = false }: Props = $props();

  const ctx = getMapContext();
  const source = layerId('route');
  const casing = `${source}-casing`;
  const line = `${source}-line`;

  const data = $derived<GeoData>({
    type: 'Feature',
    properties: {},
    geometry: { type: 'LineString', coordinates: path.map((p) => [p.lng, p.lat]) },
  });

  function colors() {
    return { line: tokenColor(ctx.host, tone), casing: tokenColor(ctx.host, 'background') };
  }

  $effect(() => {
    const map = ctx.map;
    const c = untrack(colors);
    addGeoLayers(
      map,
      source,
      untrack(() => $state.snapshot(data)),
      [
        {
          id: casing,
          type: 'line',
          source,
          layout: { 'line-cap': 'round', 'line-join': 'round' },
          paint: { 'line-color': c.casing, 'line-width': width + 4, 'line-emissive-strength': 1 },
        },
        {
          id: line,
          type: 'line',
          source,
          layout: { 'line-cap': 'round', 'line-join': 'round' },
          paint: {
            'line-color': c.line,
            'line-width': width,
            // Our token colour as is: Standard's night light would dim it.
            'line-emissive-strength': 1,
            ...(dashed ? { 'line-dasharray': [1.5, 1.5] } : {}),
          },
        },
      ],
    );
    return () => removeGeoLayers(map, source, [line, casing]);
  });

  $effect(() => setGeoData(ctx.map, source, $state.snapshot(data)));

  // Theme or tone changed: re-read the tokens.
  $effect(() => {
    void ctx.dark;
    const c = colors();
    setPaint(ctx.map, line, { 'line-color': c.line });
    setPaint(ctx.map, casing, { 'line-color': c.casing });
  });
</script>

<p class="sr-only">{label}</p>
