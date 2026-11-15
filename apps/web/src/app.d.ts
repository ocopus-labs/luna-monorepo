// See https://svelte.dev/docs/kit/types#app.d.ts
declare global {
  /** `vite.config.ts` `define`: the build target, `node` or `spa` (TAURI-02). */
  const __OCOPUS_KIT_TARGET__: string;
  /** `vite.config.ts` `define`: `PUBLIC_DISTRIBUTION` at build time (native-apps-brief §5.3). */
  const __OCOPUS_DISTRIBUTION__: string;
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
      /**
       * A guest page's theme (GC2): accent, forced mode and heading font,
       * written onto <html> for the first paint (`guestRootAttributes`).
       */
      guestTheme?: import('$lib/store/guest-theme').GuestTheme;
      /**
       * A guest page's language (i18n PR 4), chosen by its load from `?lang`,
       * the guest cookie and the browser, limited to what the business
       * offers. Paints <html lang>; the messages read it through Paraglide.
       */
      locale?: import('@ocopus/i18n').LunaLocale;
      /** A guest page found nothing (unknown slug, tracker or booking token): the page answers 404. */
      storeNotFound?: boolean;
    }
    interface PageData {
      /** A work surface (the POS) asks the tenant shell for the whole plane. */
      shellFocus?: boolean;
      /** A wide work surface (the floor plan) asks for the icon-only rail below 1280 px. */
      shellRail?: 'compact';
      /** A workspace page (the assistant) owns its own scrolling: no page padding. */
      shellFlush?: boolean;
      /** A guest page's theme (GC2); the root layout keeps <html> in step on client navigation. */
      guestTheme?: import('$lib/store/guest-theme').GuestTheme | null;
    }
    interface PageState {
      /** Shallow-routed overlays, so the back gesture closes them. */
      sheet?: 'more' | 'settings-sections' | 'hq-more';
      /**
       * F-13: what a new item's save couldn't finish, for the item's page
       * (`$lib/catalog/editor-notices`). History state, never the URL.
       */
      editorNotices?: import('$lib/catalog/editor-notices').EditorNotices;
    }
    // interface Platform {}
  }
}

export {};
