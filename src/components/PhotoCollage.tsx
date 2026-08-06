"use client";

/**
 * PhotoCollage
 * ------------
 * Native React port of Chloe's GBOOTH photo-strip booth (commit 33626c6 on
 * CardifyBooth#newcode1), rendered directly in the app instead of an iframe.
 *
 * Ported faithfully from her Gbooth.html / Gboothjava.js:
 *   - layout picker (2 / 3 / 4 slots) with her strip mock-ups
 *   - 3s countdown capture + retake, mirrored viewfinder
 *   - strip canvas (360x960) with her exact per-slot spacing maths
 *   - her 6 filters, 5 preset frame colours + colour wheel, 8 emoji stickers
 *     plus Gettysburg/ICL PNG stickers (public/stickers)
 *   - final screen: strip + print
 *
 * Deliberate differences from her standalone file, and why:
 *   - Her "home" view is dropped: the app's Photo Collage tile is already the
 *     entry point, so her second home screen would be a duplicate.
 *   - Her UI chrome was 17 PNGs (buttons/headings/background) that were never
 *     committed, so they are rebuilt in CSS using her palette and typography.
 *   - The printed strip carries the ICL mark (QR to the ICL website baked in).
 *   - Printing posts the strip PNG to /api/collage/print (silent DS-RX1 print,
 *     DoubleStrip4x6 = two strips per 4x6) instead of window.print().
 *
 * This file is the orchestrator: it owns the view state machine, the capture
 * session, the canvas compositing pipeline and the print path. The markup is
 * split into the four views under src/components/photo-collage/, the pure
 * canvas helpers live in src/lib/photo-collage/, and the tuned constants in
 * src/lib/photo-collage/constants.ts.
 */

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import QRCode from "qrcode";
import { findFrame, framesForCount } from "@/data/frame-themes";
import { useMirrorRelay } from "@/hooks/use-mirror-relay";
import { useStickerGestures } from "@/hooks/use-sticker-gestures";
import {
  CROP_ZOOM,
  DEFAULT_STRIP_COLOR,
  IMAGE_STICKERS,
  SKY,
  STRIP_GAP,
  STRIP_H,
  STRIP_PADDING_X,
  STRIP_PHOTO_W,
  STRIP_TOP_MARGIN,
  STRIP_W,
  VERTICAL_CROP_BIAS,
} from "@/lib/photo-collage/constants";
import {
  canvasFilter,
  composeFramePrintSheet,
  composePlainPrintSheet,
  drawPhotoInto,
  drawStickers,
  loadImage,
  paintFrameBleed,
  slotPhotoHeight,
  sleep,
} from "@/lib/photo-collage/canvas";
import type { CollageView, FilterName, PaletteDrag, PhotoCollageProps, Sticker } from "@/lib/photo-collage/types";
import { CameraView } from "@/components/photo-collage/CameraView";
import { DecorView } from "@/components/photo-collage/DecorView";
import { FinalView } from "@/components/photo-collage/FinalView";
import { LayoutView } from "@/components/photo-collage/LayoutView";

export function PhotoCollage({ onExit, onActivity }: PhotoCollageProps) {
  const [view, setView] = useState<CollageView>("layout");
  const [slots, setSlots] = useState(4);
  const [filter, setFilter] = useState<FilterName>("none");
  const [bgColor, setBgColor] = useState(DEFAULT_STRIP_COLOR);
  const [stickers, setStickers] = useState<Sticker[]>([]);
  // null = the plain background-colour strip. Anything else is one of Chloe's
  // custom frames; the two paths are independent all the way to the printer.
  const [frameKey, setFrameKey] = useState<string | null>(null);
  const [frameImg, setFrameImg] = useState<HTMLImageElement | null>(null);
  const [framePage, setFramePage] = useState(0);

  const [countdown, setCountdown] = useState<number | null>(null);
  const [previews, setPreviews] = useState<string[]>([]);
  const [sessionDone, setSessionDone] = useState(false);
  const [retakeNonce, setRetakeNonce] = useState(0);
  const [cameraError, setCameraError] = useState<string | null>(null);

  const [stripDataUrl, setStripDataUrl] = useState("");
  const [printState, setPrintState] = useState<"idle" | "printing" | "sent">("idle");
  const [printError, setPrintError] = useState<string | null>(null);

  const [paletteDrag, setPaletteDrag] = useState<PaletteDrag | null>(null);
  const [brandReady, setBrandReady] = useState(false);
  const [stripQrReady, setStripQrReady] = useState(false);
  // Preloaded PNG stickers, keyed by src so drawStickers can look them up
  // synchronously. `stickerImgsReady` bumps once they load so the preview
  // re-renders any already-placed image stickers.
  const stickerImgsRef = useRef<Map<string, HTMLImageElement>>(new Map());
  const [stickerImgsReady, setStickerImgsReady] = useState(false);

  const photosRef = useRef<HTMLCanvasElement[]>([]);
  // Incremented on every capture-session run so a stale/overlapping async loop
  // (StrictMode re-invoke, or re-entering the camera from Decorate) can detect
  // that a newer run has taken over and stop appending photos.
  const captureRunRef = useRef(0);
  const decorCanvasRef = useRef<HTMLCanvasElement | null>(null);
  // Offscreen copy of everything under the stickers (background/frame art, the
  // cropped photos, the branding). Repainting that is the expensive part, so it
  // is done only when one of its inputs changes and then blitted on each frame.
  const baseCanvasRef = useRef<HTMLCanvasElement | null>(null);
  const renderRafRef = useRef<number | null>(null);
  const brandImgRef = useRef<HTMLImageElement | null>(null);
  const stripQrImgRef = useRef<HTMLImageElement | null>(null);

  // Held in a ref: the parent passes an inline arrow, so depending on it
  // directly would restart the capture session on every parent render.
  const onActivityRef = useRef(onActivity);
  useEffect(() => {
    onActivityRef.current = onActivity;
  }, [onActivity]);

  // The ICL mark is local, so drawing it cannot taint the printable canvas.
  useEffect(() => {
    const img = new Image();
    img.onload = () => {
      brandImgRef.current = img;
      setBrandReady(true);
    };
    img.src = "/cardify/icl-logo.png";

    // Static QR code pointing to the ICL website
    QRCode.toDataURL("https://icl.sites.gettysburg.edu/", {
      margin: 1,
      width: 150,
      color: { dark: "#000000", light: "#ffffff" },
    })
      .then((url) => {
        const qrImg = new Image();
        qrImg.onload = () => {
          stripQrImgRef.current = qrImg;
          setStripQrReady(true);
        };
        qrImg.src = url;
      })
      .catch(() => {});
  }, []);

  // Preload the PNG stickers once so drawStickers can blit them synchronously.
  useEffect(() => {
    let remaining = IMAGE_STICKERS.length;
    const done = () => {
      remaining -= 1;
      if (remaining <= 0) setStickerImgsReady(true);
    };
    IMAGE_STICKERS.forEach(({ src }) => {
      const img = new Image();
      img.onload = () => {
        stickerImgsRef.current.set(src, img);
        done();
      };
      img.onerror = done;
      img.src = src;
    });
  }, []);

  // --- Camera relay ---------------------------------------------------------
  const { sendToMirror, stopCamera, requestMirrorPhoto } = useMirrorRelay();

  /** Clear the shot state. Called from handlers (not the effect) so we never
   *  setState synchronously inside an effect body. */
  const resetShots = useCallback(() => {
    photosRef.current = [];
    setPreviews([]);
    setSessionDone(false);
    setCountdown(null);
    setCameraError(null);
  }, []);

  const startSession = (nextSlots: number) => {
    resetShots();
    setSlots(nextSlots);
    setStickers([]);
    setFilter("none");
    setBgColor(DEFAULT_STRIP_COLOR);
    setFrameKey(null);
    setFramePage(0);
    setView("camera");
  };

  const retakeAll = () => {
    resetShots();
    setRetakeNonce((n) => n + 1);
  };

  // --- Capture session (her countdown + retake flow) -------------------------
  useEffect(() => {
    if (view !== "camera") return;
    let cancelled = false;
    const runId = ++captureRunRef.current;

    // Re-entering the camera (e.g. Back from Decorate) never appends onto a
    // previous session's photos: the entry handlers (startSession / retakeAll /
    // DecorView onBack) all call resetShots() to clear the shot state before
    // this effect runs, and `isStale` below stops any superseded async loop.

    // True once this run has been superseded or torn down — the guard against
    // two countdown loops both pushing photos.
    const isStale = () => cancelled || runId !== captureRunRef.current;

    (async () => {
      sendToMirror({ type: "mirror-start" });
      sendToMirror({ type: "mirror-ping" });
      await sleep(500);

      for (let i = 0; i < slots; i++) {
        for (let t = 3; t > 0; t--) {
          if (isStale()) return;
          setCountdown(t);
          sendToMirror({ type: "countdown", value: t });
          await sleep(1000);
        }
        if (isStale()) return;
        setCountdown(null);
        sendToMirror({ type: "countdown", value: 0 });

        const photo = await requestMirrorPhoto();
        if (isStale()) return;
        if (!photo) {
          setCameraError("Please check the camera screen and try again.");
          return;
        }

        const image = new Image();
        image.src = photo;
        await new Promise<void>((resolve) => {
          image.onload = () => resolve();
          image.onerror = () => resolve();
        });
        if (isStale()) return;

        // Cap at the chosen slot count so a rogue loop can never overshoot.
        if (image.naturalWidth > 0 && photosRef.current.length < slots) {
          const c = document.createElement("canvas");
          c.width = 640;
          c.height = 480;
          const cx = c.getContext("2d");
          if (cx) {
            // The CRT relay sends its mirrored view; flip it back for the print.
            cx.translate(640, 0);
            cx.scale(-1, 1);
            cx.drawImage(image, 0, 0, 640, 480);
            photosRef.current.push(c);
            setPreviews((p) => [...p, c.toDataURL("image/png")]);
            // Taking a shot counts as being actively used, even though the guest
            // never touched the screen.
            onActivityRef.current?.();
          }
        }
        if (i < slots - 1) await sleep(1200);
      }
      if (!isStale()) setSessionDone(true);
    })();

    return () => {
      cancelled = true;
    };
  }, [view, slots, retakeNonce, requestMirrorPhoto, sendToMirror]);

  // --- Custom frames --------------------------------------------------------
  // A frame only exists for some photo counts, so the selection is resolved
  // against the current slot count and silently drops back to the plain strip
  // when the guest switches to a count this theme was not drawn for.
  const availableFrames = useMemo(() => framesForCount(slots), [slots]);
  const framePageCount = Math.max(1, Math.ceil(availableFrames.length / 5));
  const visibleFrames = useMemo(
    () => availableFrames.slice(framePage * 5, framePage * 5 + 5),
    [availableFrames, framePage],
  );
  const activeFrame = useMemo(
    () => (frameKey ? findFrame(frameKey, slots) : undefined),
    [frameKey, slots],
  );

  // Preload the on-screen frame art; renderStrip re-runs once it is decoded.
  useEffect(() => {
    if (!activeFrame) return;
    let cancelled = false;
    loadImage(activeFrame.single.src)
      .then((img) => {
        if (!cancelled) setFrameImg(img);
      })
      .catch(() => {
        if (!cancelled) setFrameImg(null);
      });
    return () => {
      cancelled = true;
    };
  }, [activeFrame]);

  // --- Strip rendering (direct port of renderPhotoStripCanvas) --------------
  /**
   * Paint everything BELOW the stickers into the offscreen base canvas.
   *
   * This is the heavy pass: up to four photos re-cropped through a canvas
   * filter, plus (on a custom frame) a 1200x1800 PNG downscaled to 600x1800 and
   * four edge-bleed blits. It used to re-run for every sticker move; splitting
   * it out keeps a drag/pinch to the cheap `composite` below.
   */
  const renderBase = useCallback(() => {
    let canvas = baseCanvasRef.current;
    if (!canvas) {
      canvas = document.createElement("canvas");
      canvas.width = STRIP_W;
      canvas.height = STRIP_H;
      baseCanvasRef.current = canvas;
    }
    const ctx = canvas.getContext("2d");
    if (!ctx) return;

    const photos = photosRef.current;

    // Custom frame: the photos go BEHIND the art and show through its
    // transparent windows. The frame already carries its own background and
    // branding, so none of the plain-strip chrome below runs. The src check
    // keeps a half-loaded previous theme from being drawn into the new one
    // (decoded because the browser percent-encodes the spaces in her filenames).
    if (
      activeFrame &&
      frameImg &&
      decodeURIComponent(frameImg.src).endsWith(activeFrame.single.src)
    ) {
      const fx = STRIP_W / activeFrame.single.w;
      const fy = STRIP_H / activeFrame.single.h;
      ctx.fillStyle = "#ffffff";
      ctx.fillRect(0, 0, STRIP_W, STRIP_H);
      paintFrameBleed(ctx, frameImg, activeFrame.single.bleed, STRIP_W, STRIP_H);
      activeFrame.single.slots.forEach((slot, i) => {
        const src = photos[i];
        if (!src) return;
        drawPhotoInto(
          ctx,
          src,
          { x: slot.x * fx, y: slot.y * fy, w: slot.w * fx, h: slot.h * fy },
          slot.w / slot.h,
          filter,
        );
      });
      ctx.drawImage(frameImg, 0, 0, STRIP_W, STRIP_H);
      return;
    }

    ctx.fillStyle = bgColor;
    ctx.fillRect(0, 0, STRIP_W, STRIP_H);

    const slotCount = photos.length;

    // Fill one fixed content band with N equal photos + equal gaps (shared with
    // the camera preview via slotPhotoHeight), so 2/3/4-shot strips look
    // consistent and match what the guest framed — no dead space at the bottom.
    const photoW = STRIP_PHOTO_W;
    const photoH = slotPhotoHeight(slotCount);

    for (let i = 0; i < slotCount; i++) {
      const y = STRIP_TOP_MARGIN + i * (photoH + STRIP_GAP);

      // Cover-crop the source into the slot with no distortion (never stretch),
      // then reframe for the low booth camera, which captures a lot of empty
      // ceiling above the guest:
      //   - start from the largest source region matching the slot aspect,
      //   - zoom in slightly (CROP_ZOOM) to push ceiling out of frame,
      //   - centre the crop horizontally,
      //   - bias the vertical crop DOWNWARD (VERTICAL_CROP_BIAS) so the face and
      //     torso are kept and the ceiling is what gets trimmed.
      const src = photos[i];
      const targetAspect = photoW / photoH;
      let sw = src.width;
      let sh = src.width / targetAspect;
      if (sh > src.height) {
        sh = src.height;
        sw = src.height * targetAspect;
      }
      sw /= CROP_ZOOM;
      sh /= CROP_ZOOM;
      const sx = (src.width - sw) / 2;
      const sy = (src.height - sh) * VERTICAL_CROP_BIAS;

      ctx.save();
      // Clip so filters never bleed past the photo frame.
      ctx.beginPath();
      ctx.rect(STRIP_PADDING_X, y, photoW, photoH);
      ctx.clip();
      ctx.filter = canvasFilter(filter);
      // Mirror, like a real booth.
      ctx.translate(STRIP_PADDING_X + photoW, y);
      ctx.scale(-1, 1);
      ctx.drawImage(src, sx, sy, sw, sh, 0, 0, photoW, photoH);
      ctx.restore();
    }

    // Footer branding.
    ctx.fillStyle = "#ffffff";
    ctx.font = "900 30px sans-serif";
    ctx.textAlign = "center";
    (ctx as CanvasRenderingContext2D & { letterSpacing?: string }).letterSpacing = "2px";
    ctx.fillText("GETTYSBURG COLLEGE", STRIP_W / 2, STRIP_H - 206);
    (ctx as CanvasRenderingContext2D & { letterSpacing?: string }).letterSpacing = "0px";

    const brandImg = brandReady ? brandImgRef.current : null;
    if (brandImg) {
      const brandSize = 116;
      const brandX = STRIP_W - STRIP_PADDING_X - brandSize;
      const brandY = STRIP_H - 154;
      ctx.drawImage(brandImg, brandX, brandY, brandSize, brandSize);
    }

    const stripQrImg = stripQrReady ? stripQrImgRef.current : null;
    if (stripQrImg) {
      const qrSize = 116;
      const qrX = STRIP_PADDING_X;
      const qrY = STRIP_H - 154;
      ctx.drawImage(stripQrImg, qrX, qrY, qrSize, qrSize);
    }

  }, [bgColor, filter, brandReady, stripQrReady, activeFrame, frameImg]);

  // The gesture refs are owned by this component (created here, before
  // `composite` reads them) and passed INTO useStickerGestures so the hook can
  // read/write them without the React Compiler flagging hook-returned refs as
  // immutable or accessed-before-declared.
  const stickersRef = useRef<Sticker[]>([]);
  const gestureDirtyRef = useRef(false);

  /**
   * Blit the prepared base onto the visible canvas and stamp the stickers on
   * top. This is all a drag/pinch costs: one full-canvas copy plus a handful of
   * small sticker blits, with no photo re-cropping, no filter passes and no
   * frame rescale.
   */
  const composite = useCallback(() => {
    const canvas = decorCanvasRef.current;
    const base = baseCanvasRef.current;
    if (!canvas || !base) return;
    // Assigning width/height reallocates and clears the backing store, so only
    // do it when the size actually differs. STRIP_W/H are constant: once.
    if (canvas.width !== STRIP_W || canvas.height !== STRIP_H) {
      canvas.width = STRIP_W;
      canvas.height = STRIP_H;
    }
    const ctx = canvas.getContext("2d");
    if (!ctx) return;
    ctx.drawImage(base, 0, 0);
    drawStickers(ctx, stickersRef.current, stickerImgsRef.current);
  }, []);

  /** Full repaint: rebuild the base, then composite. */
  const renderStrip = useCallback(() => {
    renderBase();
    composite();
  }, [renderBase, composite]);

  /**
   * Coalesce gesture repaints to one per animation frame, so a 120-240 Hz
   * digitiser cannot queue more canvas work than the display can retire.
   */
  const scheduleComposite = useCallback(() => {
    if (renderRafRef.current != null) return;
    renderRafRef.current = requestAnimationFrame(() => {
      renderRafRef.current = null;
      composite();
    });
  }, [composite]);

  // --- Sticker gestures (drag / pinch / palette) ----------------------------
  // Extracted to src/hooks/use-sticker-gestures.ts; this hook must be called
  // after scheduleComposite (it takes it as an argument) and before the render
  // effects below that read stickersRef.
  const {
    onPointerDown,
    onPointerMove,
    onPointerUp,
    startPaletteDrag,
    movePaletteDrag,
    finishPaletteDrag,
  } = useStickerGestures({
    decorCanvasRef,
    scheduleComposite,
    setStickers,
    setPaletteDrag,
    stickersRef,
    gestureDirtyRef,
  });

  // Rebuild the base whenever one of its inputs changes. Deliberately NOT
  // dependent on `stickers`: moving a sticker must never trigger this pass.
  useEffect(() => {
    if (view !== "decor") return;
    renderStrip();
  }, [view, renderStrip]);

  // Keyed on `stickers` alone: a gesture never calls setStickers until it ends,
  // so this can't clobber the live list mid-drag.
  useEffect(() => {
    stickersRef.current = stickers;
  }, [stickers]);

  // Cheap repaint when the committed sticker list changes (added, cleared, or a
  // gesture ended) or when the PNG stickers finish preloading. Called directly
  // rather than via rAF so the strip still paints on a backgrounded tab.
  useEffect(() => {
    if (view !== "decor") return;
    composite();
  }, [view, stickers, stickerImgsReady, composite]);

  // Drop any queued gesture frame when leaving Decorate.
  useEffect(() => {
    return () => {
      if (renderRafRef.current != null) {
        cancelAnimationFrame(renderRafRef.current);
        renderRafRef.current = null;
      }
    };
  }, [view]);

  const goFinal = () => {
    const canvas = decorCanvasRef.current;
    if (!canvas) return;

    // Draw once synchronously so the captured strip reflects the final sticker
    // positions even if a coalesced (rAF) redraw was still pending.
    if (renderRafRef.current != null) {
      cancelAnimationFrame(renderRafRef.current);
      renderRafRef.current = null;
    }
    if (gestureDirtyRef.current) {
      gestureDirtyRef.current = false;
      setStickers(stickersRef.current);
    }
    renderStrip();
    const imageDataUrl = canvas.toDataURL("image/png");
    setStripDataUrl(imageDataUrl);
    stopCamera();
    setView("final");
  };

  const handlePrint = async () => {
    if (!stripDataUrl) return;
    setPrintState("printing");
    setPrintError(null);
    try {
      // Custom frames ship as ready-made 4×6 sheets; the plain-colour strip is
      // composed here into the calibrated two-up sheet. Both composers live in
      // src/lib/photo-collage/canvas.ts.
      const printDataUrl =
        (activeFrame
          ? await composeFramePrintSheet(activeFrame, filter, stickers, photosRef.current, stickerImgsRef.current)
          : await composePlainPrintSheet(stripDataUrl, bgColor)) ??
        stripDataUrl;

      const res = await fetch("/api/collage/print", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ imageDataUrl: printDataUrl }),
      });
      const data: unknown = await res.json().catch(() => null);
      if (!res.ok) {
        const msg =
          data && typeof data === "object" && "error" in data && typeof data.error === "string"
            ? data.error
            : "Could not send collage to the kiosk printer.";
        throw new Error(msg);
      }
      onActivityRef.current?.();
      setPrintState("sent");
      setTimeout(() => setPrintState("idle"), 1800);
    } catch (error) {
      setPrintError(error instanceof Error ? error.message : "Could not print collage.");
      setPrintState("idle");
    }
  };

  return (
    <div
      className="relative h-full w-full overflow-hidden font-[Arial,sans-serif]"
      style={{ backgroundColor: SKY }}
    >
      <style>{`
        @keyframes gboothPulseCount {
          0%   { transform: scale(0.95); opacity: 0.9; }
          100% { transform: scale(1.05); opacity: 1; }
        }
        .gbooth-countdown { animation: gboothPulseCount 1s infinite alternate; }
        .gbooth-wheel { position:absolute; top:-10px; left:-10px; width:68px; height:68px; border:none; background:none; cursor:pointer; -webkit-appearance:none; }
      `}</style>

      {/* ================= LAYOUT PICKER ================= */}
      {view === "layout" && (
        <LayoutView onExit={onExit} onPick={startSession} />
      )}

      {/* ================= CAMERA ================= */}
      {view === "camera" && (
        <CameraView
          slots={slots}
          previews={previews}
          countdown={countdown}
          cameraError={cameraError}
          sessionDone={sessionDone}
          onBack={() => {
            stopCamera();
            setView("layout");
          }}
          onRetakeAll={retakeAll}
          onContinue={() => setView("decor")}
        />
      )}

      {/* ================= DECORATE ================= */}
      {view === "decor" && (
        <DecorView
          bgColor={bgColor}
          setBgColor={setBgColor}
          filter={filter}
          setFilter={setFilter}
          stickers={stickers}
          setStickers={setStickers}
          frameKey={frameKey}
          setFrameKey={setFrameKey}
          framePage={framePage}
          setFramePage={setFramePage}
          framePageCount={framePageCount}
          visibleFrames={visibleFrames}
          activeFrame={activeFrame}
          paletteDrag={paletteDrag}
          decorCanvasRef={decorCanvasRef}
          onCanvasPointerDown={onPointerDown}
          onCanvasPointerMove={onPointerMove}
          onCanvasPointerUp={onPointerUp}
          onPalettePointerDown={startPaletteDrag}
          onPalettePointerMove={movePaletteDrag}
          onPalettePointerUp={finishPaletteDrag}
          onBack={() => {
            resetShots();
            setView("camera");
          }}
          onContinue={goFinal}
        />
      )}

      {/* ================= FINAL ================= */}
      {view === "final" && (
        <FinalView
          stripDataUrl={stripDataUrl}
          printState={printState}
          printError={printError}
          onHome={() => {
            stopCamera();
            onExit();
          }}
          onPrint={handlePrint}
        />
      )}
    </div>
  );
}
