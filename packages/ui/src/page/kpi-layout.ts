/**
 * The `KpiGrid` layout rules as a pure function (archetypes.md §3). The grid
 * itself lays out with container queries in CSS (no JS measuring, no layout
 * shift on first paint); this function states the same rules so they can be
 * tested and reasoned about, and the style block in `KpiGrid.svelte` must agree with
 * it (`test/page-parts.test.ts`, and the Storybook layout probe).
 *
 * - A secondary tile is never narrower than 240 px (`TILE_MIN`).
 * - The lead sits beside the tiles only when the grid is at least 44 rem
 *   wide, the lead has a breakdown (a legend) and the tiles pair up (an even
 *   count). Otherwise it is a band across the top.
 * - Tiles use exactly as many columns as there are tiles when they fit
 *   (2 from 30 rem, 3 from 45 rem); four tiles go 2 × 2 under 60 rem.
 * - With two columns an odd last tile spans the row; quiet tiles
 *   (`Kpi quietLine` / `restricted`) are one line across and don't count.
 */

export const TILE_MIN = 240;
const REM = 16;

export interface KpiLayoutInput {
  /** Width of the grid surface in px. */
  width: number;
  /** Secondary tiles that are figures (quiet lines not counted). */
  tiles: number;
  hasLead: boolean;
  /** The lead shows a legend (`BucketBar`/`MiniBar` with two or more parts). */
  leadBreakdown: boolean;
  /** `KpiGrid stack`: always put the lead above. */
  stack?: boolean;
}

export interface KpiLayout {
  leadBeside: boolean;
  /** Width the tiles share, in px. */
  cellsWidth: number;
  columns: number;
  /** The last tile spans the whole row. */
  spanLast: boolean;
  /** Narrowest tile, in px. */
  tileWidth: number;
}

export function kpiGridLayout({
  width,
  tiles,
  hasLead,
  leadBreakdown,
  stack = false,
}: KpiLayoutInput): KpiLayout {
  const leadBeside =
    hasLead && !stack && leadBreakdown && tiles > 0 && tiles % 2 === 0 && width >= 44 * REM;
  // grid-template-columns: minmax(17rem, 0.9fr) 1.6fr
  const leadWidth = leadBeside ? Math.max(17 * REM, (width * 0.9) / 2.5) : 0;
  const cellsWidth = width - leadWidth;

  let columns = Math.max(1, Math.min(tiles, Math.floor(cellsWidth / TILE_MIN)));
  if (tiles === 2 && cellsWidth >= 30 * REM) columns = 2;
  if (tiles === 3 && cellsWidth >= 45 * REM) columns = 3;
  if (tiles === 4 && cellsWidth >= 30 * REM) columns = cellsWidth >= 60 * REM ? 4 : 2;

  const spanLast =
    columns === 2 && tiles % 2 === 1 && cellsWidth >= 30 * REM && cellsWidth < 45 * REM;
  return {
    leadBeside,
    cellsWidth,
    columns,
    spanLast,
    tileWidth: tiles === 0 ? 0 : cellsWidth / columns,
  };
}
