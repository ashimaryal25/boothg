# Printing — DNP DS-RX1, the 4×6 sheet, and the 2-inch cut

Notes on how the booth prints and, most importantly, how a photo-collage print
becomes **two clean 2×6 strips** instead of one uncut 4×6. If you're chasing a
"won't cut" problem, skip to [Why the cut doesn't fire](#why-the-cut-doesnt-fire).

The printer is a **DNP DS-RX1** dye-sublimation photo printer connected to the
booth PC over USB. The app talks to it through `scripts/print-card.ps1`, which
uses the Windows print spooler via `System.Drawing.Printing`.

## How a collage print is built

The whole strip assembly happens on the **client side** before anything touches
the printer:

1. `src/components/PhotoCollage.tsx` renders the guest's strip on a
   `600 × 1800` canvas (`STRIP_W`/`STRIP_H`) — that's a 2×6 at ~290 px/in.
2. When the guest hits Print, `composePlainPrintSheet()` (in
   `src/lib/photo-collage/canvas.ts`) places **two copies** of that strip onto a
   single **`1200 × 1800`** canvas (exactly a 4×6 portrait sheet)
   and posts it to `/api/collage/print`.
3. The print route writes that PNG and calls `print-card.ps1` with
   `Mode = DoubleStrip4x6`. The script cover-fills the whole 4×6 page with the
   pre-composed image — one draw, no duplication, no gutter math.
4. **The app does not cut anything.** The physical cut is done by the **DNP
   printer queue** that has the **2-inch cut** enabled in its driver settings. A
   4×6 sent to that queue comes out as two 2×6 strips, cut down the exact
   centre — which lines up with the seam between the two strips at `x=600`.

### The border calibration (don't touch these numbers casually)

The DNP prints borderless (`Border: Disable` = overscan) and the blade lands on
the sheet's exact horizontal centre with a near-zero-width kerf. Naively
centring the strips produced strips with **no coloured border on the inner
(cut) edge** — the border was too thin and sat right under the blade.

`composePlainPrintSheet()` compensates by scaling each strip **uniformly** (no
distortion) and placing it inside its own 600-px half with independent margins:

```
OUTER_MARGIN = 40   // pink outside each strip (the outer, uncut edge)
INNER_MARGIN = 18   // pink between the strip and the centre cut
```

Calibrated by eye over several direct prints on the DS-RX1 (42/18 was a touch
inner-heavy; 40/18 matched). The full investigation — ruler sheets, direct-print
isolation, the empirical `OUTER ≈ INNER + 22px` relationship — is in
[`docs/collage-print-cut-calibration.md`](collage-print-cut-calibration.md).

These are the two knobs in `composePlainPrintSheet`. If the inner border drifts
thinner than the outer on a particular machine, raise `INNER_MARGIN` (or widen the
`OUTER − INNER` gap); `OUTER_MARGIN` sets overall frame thickness. After
changing them you must **rebuild and hard-refresh** before reprinting — see
[The deploy gotcha](#the-deploy-gotcha).

## Why the cut doesn't fire

The 2-inch cut setting only fires on the **specific queue the job is sent to**.
For `DoubleStrip4x6` the app does **not** send to the base printer. It looks for
a strip queue, in this order:

1. `CARDIFYBOOTH_STRIP_PRINTER_NAME` if it's set, else
2. `"<CARDIFYBOOTH_PRINTER_NAME>-Strips"` (e.g. `DNP DS-RX1-Strips`).

If that queue exists → the job goes there and its cut setting fires.
If it does **not** exist → the script warns loudly and falls back to the base
printer, which prints **uncut** unless the base queue itself has the cut on.

So the usual real cause of "won't cut" is a **name mismatch**: the 2-inch cut is
enabled on one queue (often the base `DNP DS-RX1`), but the app is sending
collage jobs to a differently-named queue (`...-Strips`) that has no cut — or
the strip queue doesn't exist at all and `CARDIFYBOOTH_PRINTER_NAME` isn't even
set.

### Fix (pick one)

- **Easiest:** point the app straight at the queue that already cuts. In
  `.env.local`:
  ```env
  CARDIFYBOOTH_PRINTER_NAME=<exact base DNP name, e.g. DNP DS-RX1>
  CARDIFYBOOTH_STRIP_PRINTER_NAME=<exact name of the queue whose 2-inch cut is ON>
  ```
  (These may be the same name if the base queue is the one that cuts.)
- **Or** create a queue named `<CARDIFYBOOTH_PRINTER_NAME>-Strips` on the same
  port as the DNP printer and enable the 2-inch cut in its driver settings.

Get the exact queue names with:
```powershell
Get-Printer | Select-Object Name
```

### Verify the cut

Run one collage print and watch the **server console** (the minimized window the
`Start-CardifyBooth` launcher opens). `print-card.ps1`'s output is echoed there
via `src/lib/local-card-printer.ts`:

- `Collage mode: using strip queue '<name>'` — this is the queue that cuts. ✅
- `strip queue '<name>' NOT FOUND ... THE SHEET WILL NOT BE CUT` plus the list
  of queues that DO exist — match one of those. ❌

Then confirm on paper: colour reaches all four edges, the cut is at the centre,
and both 2×6 strips have **equal** borders on their left and right. Repeat for
2-, 3-, and 4-shot strips.

## Printer setup

The cutter is controlled by a dedicated printer queue, **not** by the script.
The script finds the queue by name and sends the job there; if the queue is
missing, the job goes to the default printer and the sheet comes out uncut.

```env
# .env.local — exact DNP printer name
CARDIFYBOOTH_PRINTER_NAME=<exact name of your DNP printer>
# optional override for the strip queue (default is "<printer>-Strips")
CARDIFYBOOTH_STRIP_PRINTER_NAME=
```

To create a missing strip queue in Windows:
1. Add Printer → Local printer → Use existing port.
2. Pick the same port as the DNP printer.
3. Name it `<PrinterName>-Strips`.
4. In the driver settings, enable the 2-inch cut option.

Trading cards (`Fill4x6` mode) are deliberately **not** sent to the strip queue —
single 4×6 card, no cut.

## The deploy gotcha

`Start-CardifyBooth.ps1` only builds when `.next` is **missing** — editing
source and relaunching does **not** recompile. To ship a code change:

1. Stop node (`taskkill /F /IM node.exe`) — Windows locks `.next` during a build.
2. `npm run build` (or run the booth with `-Dev` for hot reload).
3. **Hard-refresh the kiosk tab (Ctrl+Shift+R)** — an already-open tab keeps the
   old JS even after the server restarts.

## Related

- [`docs/collage-print-cut-calibration.md`](collage-print-cut-calibration.md) —
  the full border investigation.
- [`docs/frames-and-printing.md`](frames-and-printing.md) — the custom-frame
  collage print path, which bypasses this geometry entirely.
- [`docs/../KIOSK_SETUP.md`](../KIOSK_SETUP.md) — physical booth + kiosk setup.
