// See https://svelte.dev/docs/kit/types#app.d.ts
declare global {
  namespace App {
    interface Error {
      message: string;
      /** Distinguishes "can't reach the API" from other failures (FND-FR-25). */
      kind?: 'unreachable' | 'not-found' | 'forbidden';
    }
    interface Locals {
      /** The palette for this response's <html data-palette> (the business's, else the default). */
      palette?: import('@ocopus/domain/browser').BusinessPalette;
      /**
       * A kiosk surface's first-paint theme (the public order board): set on
       * <html data-surface-theme> so a TV never flashes the OS theme.
       */
      surfaceTheme?: 'dark' | 'light';
    }
    interface PageData {
      /** A work surface (the POS) asks the tenant shell for the whole plane. */
      shellFocus?: boolean;
      /** A wide work surface (the floor plan) asks for the icon-only rail below 1280 px. */
      shellRail?: 'compact';
      /** A workspace page (the assistant) owns its own scrolling: no page padding. */
      shellFlush?: boolean;
    }
    interface PageState {
      /** Shallow-routed overlays, so the back gesture closes them. */
      sheet?: 'more' | 'settings-sections';
    }
    // interface Platform {}
  }
}

export {};
