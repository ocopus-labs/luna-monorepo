/**
 * Take photo (item editor): the square crop before upload. The picture is
 * read upright (`createImageBitmap` applies the camera's EXIF orientation),
 * the person pans and zooms a square over it, and the square is drawn at
 * most {@link CROP_OUTPUT_EDGE} px a side as WebP. The upload then takes the
 * same path as any item photo (`uploadCatalogImage`).
 */

/** Longest side of the cropped photo (item photos are kept within 1600 px). */
export const CROP_OUTPUT_EDGE = 1200;
export const CROP_MAX_ZOOM = 4;
export const CROP_ZOOM_STEP = 1.25;

export interface CropView {
  /** Centre of the square, in source pixels. */
  readonly cx: number;
  readonly cy: number;
  /** 1 = the largest square that fits; up to {@link CROP_MAX_ZOOM}. */
  readonly zoom: number;
}

/** The picture's size, in source pixels. */
export interface PictureSize {
  readonly width: number;
  readonly height: number;
}

/** A drag, in screen pixels. */
export interface PanDelta {
  readonly dx: number;
  readonly dy: number;
}

export interface CropRect {
  readonly sx: number;
  readonly sy: number;
  readonly side: number;
}

/** The view centred on the picture, zoomed out. */
export function initialView(size: PictureSize): CropView {
  return { cx: size.width / 2, cy: size.height / 2, zoom: 1 };
}

const clamp = (v: number, lo: number, hi: number) => Math.min(hi, Math.max(lo, v));

/** The square a view selects, kept inside the picture. */
export function cropRect(size: PictureSize, view: CropView): CropRect {
  const { width, height } = size;
  const zoom = clamp(view.zoom, 1, CROP_MAX_ZOOM);
  const side = Math.min(width, height) / zoom;
  const sx = clamp(view.cx - side / 2, 0, width - side);
  const sy = clamp(view.cy - side / 2, 0, height - side);
  return { sx, sy, side };
}

/** The view with its centre moved back inside the picture (after a pan or zoom). */
export function settle(size: PictureSize, view: CropView): CropView {
  const r = cropRect(size, view);
  return { cx: r.sx + r.side / 2, cy: r.sy + r.side / 2, zoom: clamp(view.zoom, 1, CROP_MAX_ZOOM) };
}

/** A drag over a `viewport`-pixel square moves the picture with the finger. */
export function panned(
  size: PictureSize,
  view: CropView,
  delta: PanDelta,
  viewport: number,
): CropView {
  const scale = cropRect(size, view).side / viewport;
  return settle(size, { ...view, cx: view.cx - delta.dx * scale, cy: view.cy - delta.dy * scale });
}

/** Zoom in (`+1`) or out (`-1`) by one step, around the centre. */
export function zoomed(size: PictureSize, view: CropView, direction: 1 | -1): CropView {
  const zoom = direction > 0 ? view.zoom * CROP_ZOOM_STEP : view.zoom / CROP_ZOOM_STEP;
  return settle(size, { ...view, zoom });
}

/** The output size: the square's own pixels, never upscaled, at most {@link CROP_OUTPUT_EDGE}. */
export function outputEdge(side: number): number {
  return Math.max(1, Math.round(Math.min(side, CROP_OUTPUT_EDGE)));
}

/** Draw the square onto a canvas `edge` px a side. */
export function drawCrop(
  ctx: CanvasRenderingContext2D,
  source: CanvasImageSource,
  rect: CropRect,
  edge: number,
): void {
  ctx.imageSmoothingQuality = 'high';
  ctx.drawImage(source, rect.sx, rect.sy, rect.side, rect.side, 0, 0, edge, edge);
}

/** The square as a WebP blob. */
export async function cropToWebp(
  source: ImageBitmap,
  view: CropView,
  quality = 0.86,
): Promise<Blob> {
  const rect = cropRect(source, view);
  const edge = outputEdge(rect.side);
  const canvas = document.createElement('canvas');
  canvas.width = edge;
  canvas.height = edge;
  const ctx = canvas.getContext('2d');
  if (!ctx) throw new Error('Canvas is not available');
  drawCrop(ctx, source, rect, edge);
  const blob = await new Promise<Blob | null>((resolve) =>
    canvas.toBlob(resolve, 'image/webp', quality),
  );
  if (!blob) throw new Error('Could not encode the image');
  return blob;
}

/** The picture read upright (the camera's EXIF orientation applied). */
export function readUpright(file: Blob): Promise<ImageBitmap> {
  return createImageBitmap(file, { imageOrientation: 'from-image' });
}
