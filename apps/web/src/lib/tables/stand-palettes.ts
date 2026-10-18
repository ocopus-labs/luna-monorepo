import type { BusinessPalette } from '@ocopus/domain/browser';

/**
 * The colours a printed table stand uses: always the business palette's
 * **light** values (paper is light whatever theme the manager's screen is
 * in), copied from `packages/ui/src/styles.css`. `stand-palettes.test.ts`
 * fails when they drift from the stylesheet.
 *
 * ground = `--background`, ink = `--foreground`, accent = `--primary`,
 * onAccent = `--primary-foreground`, muted = `--muted-foreground`.
 */
export interface StandPalette {
  readonly ground: string;
  readonly ink: string;
  readonly accent: string;
  readonly onAccent: string;
  readonly muted: string;
}

export const STAND_PALETTES: Readonly<Record<BusinessPalette, StandPalette>> = {
  luna: {
    ground: 'oklch(0.983 0.003 106)',
    ink: 'oklch(0.203 0.005 248)',
    accent: 'oklch(0.907 0.17 124)',
    onAccent: 'oklch(0.203 0.005 248)',
    muted: 'oklch(0.49 0.011 248)',
  },
  ledger: {
    ground: 'oklch(0.985 0.004 160)',
    ink: 'oklch(0.205 0.006 160)',
    accent: 'oklch(0.4 0.085 158)',
    onAccent: 'oklch(0.995 0.004 160)',
    muted: 'oklch(0.5 0.006 160)',
  },
  graphite: {
    ground: 'oklch(0.985 0.004 260)',
    ink: 'oklch(0.205 0.006 260)',
    accent: 'oklch(0.47 0.13 262)',
    onAccent: 'oklch(0.995 0.004 260)',
    muted: 'oklch(0.5 0.006 260)',
  },
  stone: {
    ground: 'oklch(0.985 0.002 70)',
    ink: 'oklch(0.205 0.004 70)',
    accent: 'oklch(0.22 0.004 70)',
    onAccent: 'oklch(0.995 0.002 70)',
    muted: 'oklch(0.5 0.004 70)',
  },
};

/** The stand palette for a `data-palette` value; luna for anything unknown. */
export function standPalette(palette: string | null | undefined): StandPalette {
  return (STAND_PALETTES as Record<string, StandPalette>)[palette ?? ''] ?? STAND_PALETTES.luna;
}
