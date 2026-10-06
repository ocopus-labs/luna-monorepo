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
      palette?: import('@ocopus/client-core').BusinessPalette;
    }
    // interface PageData {}
    interface PageState {
      /** Shallow-routed overlays, so the back gesture closes them. */
      sheet?: 'more';
    }
    // interface Platform {}
  }
}

export {};
