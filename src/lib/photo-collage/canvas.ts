// Pure canvas helpers for the photo-strip flow. Shared by the on-screen strip
// renderer (PhotoCollage.renderBase) and the print-sheet composers, so the two
// paths can never drift apart in crop/filter maths.

import type { FilterName, Sticker } from "./types";
import type { FrameBleed, FrameSlot, FrameTheme } from "@/data/frame-themes";
import {
  CROP_ZOOM,
  STRIP_FOOTER_H,
  STRIP_GAP,
  STRIP_H,
  STRIP_TOP_MARGIN,
  STRIP_W,
  VERTICAL_CROP_BIAS,
} from "./constants";

/** Photo height for a given slot count under the shared layout band. */
export function slotPhotoHeight(slotCount: number): number {
  const contentH = STRIP_H - STRIP_TOP_MARGIN - STRIP_FOOTER_H;
  return slotCount > 0 ? (contentH - (slotCount - 1) * STRIP_GAP) / slotCount : contentH;
}

/**
 * Draw one captured photo into `dest`, cover-cropped and reframed exactly the
 * way the plain-colour strip does it (see renderBase in PhotoCollage for why
 * the zoom and the downward bias exist), mirrored like a real booth.
 *
 * `cropAspect` is kept separate from the destination's own aspect so the custom
 * frames can crop to what the guest saw on screen and then stretch that into a
 * print slot with a slightly different shape — Chloe's print sheets squeeze the
 * slots horizontally on purpose to cancel the printer's stretch.
 */
export function drawPhotoInto(
  ctx: CanvasRenderingContext2D,
  src: CanvasImageSource & { width: number; height: number },
  dest: FrameSlot,
  cropAspect: number,
  filterName: FilterName,
) {
  let sw = src.width;
  let sh = src.width / cropAspect;
  if (sh > src.height) {
    sh = src.height;
    sw = src.height * cropAspect;
  }
  sw /= CROP_ZOOM;
  sh /= CROP_ZOOM;
  const sx = (src.width - sw) / 2;
  const sy = (src.height - sh) * VERTICAL_CROP_BIAS;

  ctx.save();
  ctx.beginPath();
  ctx.rect(dest.x, dest.y, dest.w, dest.h);
  ctx.clip();
  ctx.filter = canvasFilter(filterName);
  ctx.translate(dest.x + dest.w, dest.y);
  ctx.scale(-1, 1);
  ctx.drawImage(src, sx, sy, sw, sh, 0, 0, dest.w, dest.h);
  ctx.restore();
}

/**
 * Paint the artwork's outermost opaque pixels outward into its transparent
 * edge bands. Every one of Chloe's print sheets stops ~20px short of the top
 * edge (two stop ~50px short on the right); without this those bands reach the
 * paper as white slivers along the strip edges.
 */
export function paintFrameBleed(
  ctx: CanvasRenderingContext2D,
  art: HTMLImageElement,
  bleed: FrameBleed,
  destW: number,
  destH: number,
) {
  const sx = art.naturalWidth / destW;
  const sy = art.naturalHeight / destH;
  const { top, bottom, left, right } = bleed;
  if (top > 0) {
    ctx.drawImage(art, 0, top * sy, art.naturalWidth, 1, 0, 0, destW, top);
  }
  if (bottom > 0) {
    const srcY = art.naturalHeight - bottom * sy - 1;
    ctx.drawImage(art, 0, srcY, art.naturalWidth, 1, 0, destH - bottom, destW, bottom);
  }
  if (left > 0) {
    ctx.drawImage(art, left * sx, 0, 1, art.naturalHeight, 0, 0, left, destH);
  }
  if (right > 0) {
    const srcX = art.naturalWidth - right * sx - 1;
    ctx.drawImage(art, srcX, 0, 1, art.naturalHeight, destW - right, 0, right, destH);
  }
}

/**
 * Stickers are placed in STRIP_W x STRIP_H space; `scale`/`offsetX` map them
 * onto a print sheet half.
 */
export function drawStickers(
  ctx: CanvasRenderingContext2D,
  stickers: Sticker[],
  images: Map<string, HTMLImageElement>,
  scale = 1,
  offsetX = 0,
) {
  ctx.save();
  stickers.forEach((s) => {
    if (s.src) {
      // Image sticker: fit inside a `size`x`size` box preserving aspect ratio,
      // centred on (x, y). Skipped if the PNG hasn't finished preloading.
      const img = images.get(s.src);
      if (!img || !img.complete || !img.naturalWidth) return;
      const box = s.size * scale;
      const ar = img.naturalWidth / img.naturalHeight;
      const w = ar >= 1 ? box : box * ar;
      const h = ar >= 1 ? box / ar : box;
      ctx.drawImage(img, offsetX + s.x * scale - w / 2, s.y * scale - h / 2, w, h);
      return;
    }
    ctx.font = `${s.size * scale}px Arial`;
    ctx.textBaseline = "middle";
    ctx.textAlign = "center";
    ctx.fillText(s.emoji, offsetX + s.x * scale, s.y * scale);
  });
  ctx.restore();
}

export function loadImage(src: string): Promise<HTMLImageElement> {
  return new Promise((resolve, reject) => {
    const img = new Image();
    img.onload = () => resolve(img);
    img.onerror = () => reject(new Error(`frame image failed to load: ${src}`));
    img.src = src;
  });
}

/** Her exact Safari-safe canvas filter strings. */
export function canvasFilter(name: FilterName): string {
  switch (name) {
    case "traditional":
      return "grayscale(100%) contrast(120%) brightness(103%)";
    case "sepia":
      return "sepia(75%) saturate(115%) contrast(105%)";
    case "soft":
      return "brightness(114%) contrast(92%) saturate(108%)";
    case "y2k":
      return "contrast(120%) brightness(108%) saturate(50%) hue-rotate(-8deg)";
    case "vivid":
      return "contrast(112%) saturate(170%) brightness(104%)";
    default:
      return "none";
  }
}

export const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

/**
 * Compose a full 4×6 sheet with two identical plain-colour strips side-by-side,
 * so the printer's centre cut yields two complete 2×6 strips (a classic
 * photobooth pair) instead of bisecting a single strip.
 *
 * Built from the captured strip PNG (`stripDataUrl`), NOT from the live decor
 * canvas: by the time the guest taps Print we are on the "final" view and the
 * decor canvas is unmounted. Reading that unmounted canvas is what silently
 * dropped this to a single strip, which the DNP queue then cover-scaled to the
 * whole 4×6 and cut through the middle.
 */
export async function composePlainPrintSheet(
  stripDataUrl: string,
  bgColor: string,
): Promise<string | null> {
  if (!stripDataUrl) return null;

  const strip = new Image();
  strip.src = stripDataUrl;
  try {
    await new Promise<void>((resolve, reject) => {
      strip.onload = () => resolve();
      strip.onerror = () => reject(new Error("strip image failed to load"));
    });
  } catch {
    return null;
  }

  // 4:6 portrait sheet.
  const sheetH = 1800;
  const sheetW = 1200;
  const halfW = sheetW / 2; // 600 — the physical 2-inch cut line

  // The DNP centre cut lands exactly on the sheet centre (x=600) with an
  // essentially zero-width kerf — verified with a printed ruler: a 1px line
  // drawn at x=600 comes out split across BOTH strips' inner edges. So nothing
  // is trimmed; the earlier strips lost their inner frame only because the
  // border there was too thin and sat right under the blade.
  //
  // ►► THESE ARE THE KNOBS ◄◄  (px, ~290px/inch so 1px ≈ 0.088mm.) The blade
  // shaves a little off each strip's INNER edge at the seam, so the inner
  // margin is set LARGER than the outer one — after the cut they come out
  // equal. Tune by eye on a print: if the inner border is still thinner, raise
  // INNER_MARGIN; if it's now fatter, lower it. OUTER_MARGIN sets the overall
  // frame thickness. After changing, rebuild (npm run build) or run the booth
  // in -Dev mode, and HARD-REFRESH the tab (Ctrl+Shift+R) before reprinting.
  const OUTER_MARGIN = 40; // pink outside each strip (outer edge)
  const INNER_MARGIN = 18; // pink from strip to the centre cut

  const stripTargetW = halfW - OUTER_MARGIN - INNER_MARGIN;
  const scale = stripTargetW / strip.width; // uniform — no distortion
  const stripTargetH = strip.height * scale;
  const yTop = (sheetH - stripTargetH) / 2; // centre vertically; even top/bottom margin too

  const sheet = document.createElement("canvas");
  sheet.width = sheetW;
  sheet.height = sheetH;
  const ctx = sheet.getContext("2d");
  if (!ctx) return null;

  // Fill the entire sheet with the strip background so there is no white paper
  // anywhere — the coloured border bleeds to every edge.
  ctx.fillStyle = bgColor;
  ctx.fillRect(0, 0, sheetW, sheetH);

  // Left strip: OUTER_MARGIN from the left paper edge, inner edge short of centre.
  ctx.drawImage(strip, OUTER_MARGIN, yTop, stripTargetW, stripTargetH);

  // Right strip (identical): INNER_MARGIN to the right of centre.
  ctx.drawImage(strip, halfW + INNER_MARGIN, yTop, stripTargetW, stripTargetH);

  return sheet.toDataURL("image/png");
}

/**
 * Custom-frame print path. Chloe's `backendstrip/` files are already complete
 * 1200x1800 sheets: both strips laid out, the pattern bled across the centre
 * seam, and the printer's edge compensation baked into the artwork by hand
 * (measured on real prints). So this deliberately BYPASSES composePlainPrintSheet —
 * no background fill, no 542px rescale, no OUTER/INNER inset. All we add are
 * the photos and the guest's stickers.
 *
 * The print slots are narrower than the on-screen ones because that squeeze
 * is part of the compensation, so each photo is cropped to the shape the
 * guest saw on screen and then stretched into the print slot.
 */
export async function composeFramePrintSheet(
  frame: FrameTheme,
  filter: FilterName,
  stickers: Sticker[],
  photos: HTMLCanvasElement[],
  stickerImages: Map<string, HTMLImageElement>,
): Promise<string | null> {
  let art: HTMLImageElement;
  try {
    art = await loadImage(frame.print.src);
  } catch {
    return null;
  }

  const sheet = document.createElement("canvas");
  sheet.width = frame.print.w;
  sheet.height = frame.print.h;
  const ctx = sheet.getContext("2d");
  if (!ctx) return null;

  ctx.fillStyle = "#ffffff";
  ctx.fillRect(0, 0, sheet.width, sheet.height);
  paintFrameBleed(ctx, art, frame.print.bleed, sheet.width, sheet.height);

  const cropAspect = (i: number) => {
    const s = frame.single.slots[i];
    return s ? s.w / s.h : 1;
  };
  for (const side of ["left", "right"] as const) {
    frame.print.slots[side].forEach((slot, i) => {
      const src = photos[i];
      if (src) drawPhotoInto(ctx, src, slot, cropAspect(i), filter);
    });
  }

  ctx.drawImage(art, 0, 0, sheet.width, sheet.height);

  // Stickers sit on top of the art, once per strip half.
  const halfW = sheet.width / 2;
  const scale = halfW / STRIP_W;
  drawStickers(ctx, stickers, stickerImages, scale, 0);
  drawStickers(ctx, stickers, stickerImages, scale, halfW);

  return sheet.toDataURL("image/png");
}
