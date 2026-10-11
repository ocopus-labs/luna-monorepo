declare module 'opentype.js' {
  interface BoundingBox {
    x1: number;
    y1: number;
    x2: number;
    y2: number;
  }
  interface Path {
    getBoundingBox(): BoundingBox;
    toPathData(options?: number | { decimalPlaces?: number; flipY?: boolean }): string;
  }
  interface PathOptions {
    kerning?: boolean;
    letterSpacing?: number;
    tracking?: number;
  }
  interface Font {
    getPath(text: string, x: number, y: number, fontSize: number, options?: PathOptions): Path;
  }
  export function parse(buffer: ArrayBuffer): Font;
  export type { Font, Path };
}

declare module 'qrcode' {
  export function toString(text: string, options?: Record<string, unknown>): Promise<string>;
  const qrcode: { toString: typeof toString };
  export default qrcode;
}
