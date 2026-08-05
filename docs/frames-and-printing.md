# Custom frames — the theme picker and the print path

The Customize step lets guests pick one of Chloe's designed frame themes
(soccer, basketball, doodles, …) instead of a plain background colour. This is
an **addition on top of** the plain-colour strip path — the plain path (5 preset
colours + colour wheel) still works exactly as before, including its calibrated
`composeForPrint` geometry (`OUTER_MARGIN=40` / `INNER_MARGIN=18` on the 4×6,
see [`printing.md`](printing.md)). Those numbers came from days of physical print
calibration on the DS-RX1; don't touch them.

## Why every theme has TWO files (the printer story)

The DNP DS-RX1 prints borderless (driver `Border: Disable` = overscan) and cuts
the 4×6 into two 2×6 strips at the centre. A symmetric layout does **not** come
out symmetric on paper — edges get eaten unevenly. The plain-colour path
compensates in code (the 40/18 inset). Chloe compensates **in the artwork
itself**:

- `public/frames/single/…` — the **even**, correct-looking 2×6 frame
  (transparent photo windows, branding baked in). This is what the guest sees
  on screen. Source artwork: the `GBooth` repo's `Photo Booth-strip/` folder.
- `public/frames/print/backend-…` — a **complete pre-composed 4×6**: both strips
  already side by side, the pattern bleeding across the centre seam, and the
  printer's edge compensation drawn in by hand and verified with real test
  prints. It deliberately looks uneven on screen so it comes out even on paper.
  Source artwork: the `GBooth` repo's `backendstrip/` folder.

So: the guest sees the even `single` file; the printer receives the uneven
`print` file with the photos composited in.

## How it's implemented

All the app-side work lives in `src/components/PhotoCollage.tsx`:

- `frameKey` / `frameImg` state — `null` means the plain-colour path (unchanged).
- The theme picker replaces the old "Custom themes coming soon!" stub in the
  STRIPS panel: a "Plain" tile first, then one tile per theme that exists for
  the guest's current photo count (2/3/4). A theme picked at 3 shots silently
  drops back to Plain if the guest re-picks a count that theme doesn't have
  (`availableFrames` / `activeFrame`).
- `renderStrip` — when a frame is active: photos are drawn first
  (cover-cropped, mirrored, filtered — same maths as the plain strip via the
  shared `drawPhotoInto` helper), then the frame PNG is drawn on top so photos
  show through its transparent windows. Stickers go on top of the art.
- `composeFrameForPrint` — the print path. It composites against the **backend
  4×6** sheet: photos into the left-half and right-half windows, art on top,
  stickers duplicated onto both halves. Each photo is cropped to the `single`
  frame's window aspect (what the guest saw) and then stretched into the print
  window — the horizontal squeeze between the two is part of Chloe's
  compensation, so that's intentional, not a bug.
- `handlePrint` picks the path: `activeFrame ? composeFrameForPrint : composeForPrint`.
- `paintFrameBleed` — Chloe's exports stop short of the paper edge in places
  (every print sheet has a ~20px fully-transparent band at the top; `tech-2pic`
  and `penhall-2pic` also ~50px on the right). Those would print as white
  slivers, so the outermost opaque row/column of the art is smeared outward to
  fill them.

`src/data/frame-themes.ts` is the manifest: for every `{theme, photoCount}` it
stores both file paths, the photo-window rectangles, and the transparent
edge-band widths. **It is generated — don't edit it by hand.** Regenerate with:

```powershell
python scripts/generate-frame-manifest.py
```

(needs Python + Pillow + scipy + numpy). The script detects the windows from
each PNG's alpha channel. If Chloe adds or re-exports a frame: drop the PNGs
into `public/frames/single|print/`, add the filename pair to the `THEMES` table
at the top of the script, rerun it, and commit both. (There's also a `.mjs`
variant of the generator in `scripts/`.)

### Filename traps (verified visually — don't "fix" these)

- Frontend `baseball pic*.png` is actually the **FOOTBALL** art → paired with
  `backend-football-*`. Frontend `lacrosse pic*.png` is the **LACROSSE** art →
  paired with `backend-softball-*`. The names are misnomers on one side each;
  the manifest table encodes the correct pairing.
- Not every theme exists at every count (no animal 2pic, no soccer 2pic
  frontend, no picnic 4pic frontend, no window 2pic backend). The manifest only
  contains complete pairs — 38 variants across 14 themes.
- `trial printing*.png`, `2pixel moved.png`, `circuit2-2.png` etc. are Chloe's
  test files and are deliberately excluded.

## Print path

Custom frames **bypass `composeForPrint` entirely.** The backend sheet goes to
`/api/collage/print` → `scripts/print-card.ps1` (`DoubleStrip4x6`, `-Strips`
queue) as-is at 1200×1800. So everything in [`printing.md`](printing.md) about
the cut queue still applies: the job must reach the strip queue with the 2-inch
cut enabled, or the sheet comes out uncut.

## If a print comes out wrong

- Wrong/shifted cut or eaten edges on a **custom frame** → it's an
  artwork-level problem. Measure which edge and by how much, and report back so
  Chloe can adjust the backend sheet. Don't compensate in code.
- Eaten edges on a **plain strip** → that's the old calibrated path; if it
  regressed, diff `composeForPrint` against `main` — it should be untouched.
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
