/**
 * The `KpiGrid` layout rules as a pure function (archetypes.md §3). The grid
 * itself lays out with container queries in CSS (no JS measuring, no layout
 * shift on first paint); this function states the same rules so they can be
 * tested and reasoned about, and the style block in `KpiGrid.svelte` must
 * agree with it (`test/page.test.ts`, and the Storybook layout probe).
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
const TWO_COLUMNS = 30 * REM;
const THREE_COLUMNS = 45 * REM;
const FOUR_COLUMNS = 60 * REM;
const LEAD_BESIDE = 44 * REM;
const LEAD_MIN = 17 * REM;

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

/** The lead earns its own column: a breakdown, tiles that pair up, room. */
function leadSitsBeside({ width, tiles, hasLead, leadBreakdown, stack }: KpiLayoutInput): boolean {
  const pairs = tiles > 0 && tiles % 2 === 0;
  return hasLead && !stack && leadBreakdown && pairs && width >= LEAD_BESIDE;
}

/** Columns for `tiles` in `cellsWidth`: auto-fit at 240 px, then the even-row overrides. */
function columnsFor(tiles: number, cellsWidth: number): number {
  const fit = Math.max(1, Math.min(tiles, Math.floor(cellsWidth / TILE_MIN)));
  if (cellsWidth < TWO_COLUMNS) return fit;
  if (tiles === 2) return 2;
  if (tiles === 3) return cellsWidth >= THREE_COLUMNS ? 3 : fit;
  if (tiles === 4) return cellsWidth >= FOUR_COLUMNS ? 4 : 2;
  return fit;
}

export function kpiGridLayout(input: KpiLayoutInput): KpiLayout {
  const leadBeside = leadSitsBeside(input);
  // grid-template-columns: minmax(17rem, 0.9fr) 1.6fr
  const leadWidth = leadBeside ? Math.max(LEAD_MIN, (input.width * 0.9) / 2.5) : 0;
  const cellsWidth = input.width - leadWidth;
  const columns = columnsFor(input.tiles, cellsWidth);
  const twoColumnBand = cellsWidth >= TWO_COLUMNS && cellsWidth < THREE_COLUMNS;
  const spanLast = columns === 2 && input.tiles % 2 === 1 && twoColumnBand;
  return {
    leadBeside,
    cellsWidth,
    columns,
    spanLast,
    tileWidth: input.tiles === 0 ? 0 : cellsWidth / columns,
  };
}
