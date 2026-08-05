# Custom frames — the theme picker and the print path

The Customize step lets guests pick one of Chloe's designed frame themes
(soccer, basketball, doodles, …) instead of a plain background colour. This is
an **addition on top of** the plain-colour strip path — the plain path (5 preset
colours + colour wheel) still works exactly as before, including its calibrated
`composePlainPrintSheet` geometry (`OUTER_MARGIN=40` / `INNER_MARGIN=18` on the 4×6,
see [`printing.md`](printing.md)). Those numbers came from days of physical print
calibration on the DS-RX1; don't touch them.

## Why every theme has TWO files (the printer story)

The DNP DS-RX1 prints borderless (driver `Border: Disable` = overscan) and cuts
the 4×6 into two 2×6 strips at the centre. A symmetric layout does **not** come
out symmetric on paper — edges get eaten unevenly, so you can't just place two
even strips side by side on a 4×6 and expect even printed edges. The plain-colour
path compensates in code (the 40/18 inset). Chloe compensates **in the artwork
itself**:

- `public/frames/single/…` — the on-screen 2×6 frame: transparent photo windows,
  branding baked in. This is what the guest decorates on screen; it has no
  print-time edge layout of its own. Source artwork: the `GBooth` repo's
  `Photo Booth-strip/` folder.
- `public/frames/print/backend-…` — a **complete pre-composed 4×6**: both strips
  already side by side, each offset inside its own 600px half by the printer's
  edge compensation (outer edge 40px, centre seam 18px — the
  `40px·photos·18px | 18px·photos·40px` arrangement), the pattern bleeding across
  the centre seam, and the whole thing verified with real test prints. After the
  centre cut each 2×6 strip comes out with even borders. Source artwork: the
  `GBooth` repo's `backendstrip/` folder.

So the `single` file is what the guest sees on screen; the `print` file is the
calibrated sheet the printer actually receives, with the photos composited in.

## How it's implemented

The collage code is split into an orchestrator plus a pure canvas layer, so the
print maths and the UI stay separate:

- **`src/components/PhotoCollage.tsx`** — the orchestrator. Owns the 4-step
  state machine (`layout → camera → decor → final`), the capture session, the
  strip `renderBase` / `composite` pipeline, and the sticker gesture handlers.
  It renders one of the four views below and wires their callbacks (camera
  polling, palette drags, exit/activity, print). It keeps the same `PhotoCollage`
  export that `BoothApp` imports.
- **`src/lib/photo-collage/canvas.ts`** — the pure drawing layer.
  - `drawPhotoInto` — the cover-crop + mirror + filter used by both the plain
    strip and framed strips.
  - `composePlainPrintSheet(stripDataUrl, bgColor)` — the plain-colour 4×6
    (`OUTER_MARGIN=40` / `INNER_MARGIN=18`).
  - `composeFramePrintSheet(frame, filter, stickers, photos, stickerImages)` —
    the custom-frame 4×6: photos into the left-half and right-half windows, art
    on top, stickers duplicated onto both halves. Each photo is cropped to the
    `single` frame's window aspect (what the guest saw) and then stretched into
    the print window — the horizontal squeeze between the two is part of
    Chloe's compensation, so that's intentional, not a bug.
  - `paintFrameBleed` — Chloe's exports stop short of the paper edge in places
    (every print sheet has a ~20px fully-transparent band at the top;
    `tech-2pic` and `penhall-2pic` also ~50px on the right). Those would print
    as white slivers, so the outermost opaque row/column of the art is smeared
    outward to fill them.
- **`src/components/photo-collage/`** — the four presentational views
  (`LayoutView`, `CameraView`, `DecorView`, `FinalView`), one per step.
- **`src/lib/photo-collage/constants.ts`** — strip dimensions, filters, sticker
  catalogue, and the shared button/heading class strings.
- **`src/lib/photo-collage/types.ts`** — `CollageView`, `Sticker`,
  `PaletteDrag`, and `PhotoCollageProps`.

Frame picking (still orchestrator state): `frameKey` / `frameImg` — `null` means
the plain-colour path (unchanged). The theme picker replaces the old "Custom
themes coming soon!" stub in the STRIPS panel: a "Plain" tile first, then one
tile per theme that exists for the guest's current photo count (2/3/4). A theme
picked at 3 shots silently drops back to Plain if the guest re-picks a count
that theme doesn't have (`availableFrames` / `activeFrame`).

`renderStrip` (in the orchestrator) — when a frame is active: photos are drawn
first (cover-cropped, mirrored, filtered — same maths as the plain strip via the
shared `drawPhotoInto` helper), then the frame PNG is drawn on top so photos
show through its transparent windows. Stickers go on top of the art.

`handlePrint` picks the path:
`activeFrame ? composeFramePrintSheet(...) : composePlainPrintSheet(...)`.

`src/data/frame-themes.json` is the manifest: for every `{theme, photoCount}` it
stores both file paths, the photo-window rectangles, and the transparent
edge-band widths. **It is generated — don't edit it by hand.** Regenerate with:

```powershell
node scripts/generate-frame-manifest.mjs
```

(needs Node + sharp). The script detects the windows from
each PNG's alpha channel. If Chloe adds or re-exports a frame: drop the PNGs
into `public/frames/single|print/`, add the filename pair to the `THEMES` table
at the top of the script, rerun it, and commit both.

The types + `FRAME_THEMES` / `findFrame` / `framesForCount` loader live in
`src/data/frame-themes.ts` (hand-written). The app imports from there — never
from the JSON directly — so the import surface stays stable.

### Filename traps (verified visually — don't "fix" these)

- Frontend `baseball pic*.png` is actually the **FOOTBALL** art → paired with
  `backend-football-*`. Frontend `lacrosse pic*.png` is the **LACROSSE** art →
  paired with `backend-softball-*`. The names are misnomers on one side each;
  the manifest table encodes the correct pairing.
- Not every theme exists at every count (no animal 2pic, no window 2pic — those
  pairs were never drawn). The manifest only contains complete pairs — 40
  variants across 14 themes.
- `trial printing*.png`, `2pixel moved.png`, `circuit2-2.png` etc. are Chloe's
  test files and are deliberately excluded.

## Print path

Custom frames **bypass `composePlainPrintSheet` entirely.** The backend sheet goes to
`/api/collage/print` → `scripts/print-card.ps1` (`DoubleStrip4x6`, `-Strips`
queue) as-is at 1200×1800. So everything in [`printing.md`](printing.md) about
the cut queue still applies: the job must reach the strip queue with the 2-inch
cut enabled, or the sheet comes out uncut.

## If a print comes out wrong

- Wrong/shifted cut or eaten edges on a **custom frame** → it's an
  artwork-level problem. Measure which edge and by how much, and report back so
  Chloe can adjust the backend sheet. Don't compensate in code.
- Eaten edges on a **plain strip** → that's the old calibrated path; if it
  regressed, diff `composePlainPrintSheet` against `main` — it should be untouched.
- White sliver at a strip edge on a custom frame → `paintFrameBleed` should
  have covered it; check the manifest's `bleed` values for that frame and
  regenerate the manifest.

## Running it

- Booth: normal kiosk start (`npm run build`, then the usual launcher). No new
  dependencies, but the print path is client-side, so **hard-refresh the kiosk
  tab (Ctrl+Shift+R)** after pulling changes.
- Laptop dev: `npm run dev` with `NEXT_PUBLIC_DEV_CAMERA=1` in `.env.local` to
  use the laptop webcam. **Never set that flag on the kiosk** — it would fight
  the camera-mirror window.
- Printing needs `CARDIFYBOOTH_PRINTER_NAME` (+ optionally
  `CARDIFYBOOTH_STRIP_PRINTER_NAME`) in `.env.local` and the DNP `-Strips`
  queue with the 2-inch cut enabled — unchanged from before, see
  [`printing.md`](printing.md).
