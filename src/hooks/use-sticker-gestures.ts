"use client";

// Drag/pinch + palette-drag logic for the Decorate view. Extracted from
// PhotoCollage.tsx because it is self-contained (pointer input → refs → one
// repaint) and because it carries hard-won crash-avoidance — see the pinch note
// on onPointerMove, and the guarded release on onPointerUp.
//
// The hook only owns the transient gesture refs (activePointers, pinch, drag,
// paletteDrag). `stickersRef`/`gestureDirtyRef` are created by the orchestrator
// and passed in, so the React Compiler sees them as plain component refs.

import { useRef } from "react";
import type { Dispatch, PointerEvent as ReactPointerEvent, RefObject, SetStateAction } from "react";
import {
  EMOJI_STICKER_SIZE,
  IMAGE_STICKER_SIZE,
  STRIP_H,
  STRIP_W,
} from "@/lib/photo-collage/constants";
import type { PaletteDrag, Sticker } from "@/lib/photo-collage/types";

type GestureInputs = {
  decorCanvasRef: RefObject<HTMLCanvasElement | null>;
  scheduleComposite: () => void;
  setStickers: Dispatch<SetStateAction<Sticker[]>>;
  setPaletteDrag: Dispatch<SetStateAction<PaletteDrag | null>>;
  stickersRef: RefObject<Sticker[]>;
  gestureDirtyRef: RefObject<boolean>;
};

export function useStickerGestures({
  decorCanvasRef,
  scheduleComposite,
  setStickers,
  setPaletteDrag,
  stickersRef,
  gestureDirtyRef,
}: GestureInputs) {
  // Live sticker positions during a gesture. Dragging writes here instead of to
  // React state (see onPointerMove), so `stickers` is the committed value.
  const activePointersRef = useRef<Map<number, { x: number; y: number }>>(new Map());
  const pinchRef = useRef<{ id: number; startDist: number; startSize: number } | null>(null);
  const dragRef = useRef<{ id: number; dx: number; dy: number } | null>(null);
  const paletteDragRef = useRef<PaletteDrag | null>(null);

  const canvasCoords = (e: ReactPointerEvent<HTMLCanvasElement>) => {
    const box = e.currentTarget.getBoundingClientRect();
    return {
      x: ((e.clientX - box.left) / box.width) * STRIP_W,
      y: ((e.clientY - box.top) / box.height) * STRIP_H,
    };
  };

  /** Capture is best-effort: a pointer can already be gone (or synthetic). */
  const capturePointer = (el: HTMLElement, pointerId: number) => {
    try {
      el.setPointerCapture(pointerId);
    } catch {}
  };

  const releasePointer = (el: HTMLElement, pointerId: number) => {
    try {
      if (el.hasPointerCapture(pointerId)) el.releasePointerCapture(pointerId);
    } catch {}
  };

  /** Apply a gesture edit to the live list and queue one repaint. */
  const updateActiveSticker = (id: number, patch: Partial<Sticker>) => {
    stickersRef.current = stickersRef.current.map((s) =>
      s.id === id ? { ...s, ...patch } : s,
    );
    gestureDirtyRef.current = true;
    scheduleComposite();
  };

  const onPointerDown = (e: ReactPointerEvent<HTMLCanvasElement>) => {
    const p = canvasCoords(e);
    activePointersRef.current.set(e.pointerId, p);
    const live = stickersRef.current;

    if (activePointersRef.current.size === 1) {
      for (let i = live.length - 1; i >= 0; i--) {
        const s = live[i];
        if (Math.hypot(p.x - s.x, p.y - s.y) < s.size / 1.2) {
          dragRef.current = { id: s.id, dx: p.x - s.x, dy: p.y - s.y };
          capturePointer(e.currentTarget, e.pointerId);
          break;
        }
      }
    } else if (activePointersRef.current.size === 2 && dragRef.current) {
      const pts = Array.from(activePointersRef.current.values());
      const dist = Math.hypot(pts[0].x - pts[1].x, pts[0].y - pts[1].y);
      const activeSticker = live.find((s) => s.id === dragRef.current!.id);
      // A zero start distance would scale by Infinity/NaN on the first move.
      if (activeSticker && dist > 0) {
        pinchRef.current = { id: activeSticker.id, startDist: dist, startSize: activeSticker.size };
        // Capture the second finger too, so sliding it past the canvas edge
        // mid-pinch doesn't fire pointerout and silently cancel the zoom.
        capturePointer(e.currentTarget, e.pointerId);
      }
    }
  };

  // Sticker moves are written to `stickersRef` and repainted directly, NOT
  // pushed through setStickers; the committed list is updated once, on pointer up.
  //
  // This is what took the booth down on zoom. The pinch branch used to queue
  //
  //   setStickers(prev => prev.map(s => s.id === pinchRef.current!.id ? ... ))
  //
  // once per pointer sample. React does not run that updater when it is queued —
  // it replays it during the next render. Lifting a finger sets pinchRef.current
  // to null first, so the last queued updater dereferenced null *inside render*:
  // "TypeError: Cannot read properties of null (reading 'id')". An error thrown
  // in render escapes to Next's global error boundary and replaces the whole app
  // with its "This page couldn't load" screen — which is the crash page guests
  // were seeing, not a browser/GPU crash.
  //
  // A ref holds the live value at the moment it is read, so there is no stale
  // dereference to make. Dragging never hit this because pointer up nulls
  // dragRef only after the queue has drained on a one-finger gesture.
  const onPointerMove = (e: ReactPointerEvent<HTMLCanvasElement>) => {
    const p = canvasCoords(e);
    if (activePointersRef.current.has(e.pointerId)) {
      activePointersRef.current.set(e.pointerId, p);
    }

    if (activePointersRef.current.size >= 2 && pinchRef.current) {
      const pts = Array.from(activePointersRef.current.values());
      const dist = Math.hypot(pts[0].x - pts[1].x, pts[0].y - pts[1].y);
      const newSize = Math.max(
        20,
        Math.min(600, pinchRef.current.startSize * (dist / pinchRef.current.startDist)),
      );
      if (Number.isFinite(newSize)) {
        updateActiveSticker(pinchRef.current.id, { size: newSize });
      }
    } else if (activePointersRef.current.size === 1 && dragRef.current) {
      updateActiveSticker(dragRef.current.id, {
        x: p.x - dragRef.current.dx,
        y: p.y - dragRef.current.dy,
      });
    }
  };

  const onPointerUp = (e: ReactPointerEvent<HTMLCanvasElement>) => {
    activePointersRef.current.delete(e.pointerId);
    // Guarded release: only the finger that grabbed the sticker was captured, so
    // the old unconditional releasePointerCapture threw NotFoundError when the
    // *second* finger of a pinch was the last one lifted — a second route to the
    // same crash screen.
    releasePointer(e.currentTarget, e.pointerId);
    if (activePointersRef.current.size < 2) {
      pinchRef.current = null;
    }
    if (activePointersRef.current.size === 0) {
      dragRef.current = null;
      // Publish the gesture result once it is over, so print/export and the rest
      // of the UI see the final position and size.
      if (gestureDirtyRef.current) {
        gestureDirtyRef.current = false;
        setStickers(stickersRef.current);
      }
    }
  };

  const startPaletteDrag = (
    emoji: string,
    src: string | undefined,
    e: ReactPointerEvent<HTMLButtonElement>,
  ) => {
    e.preventDefault();
    const nextDrag = { emoji, src, x: e.clientX, y: e.clientY };
    paletteDragRef.current = nextDrag;
    setPaletteDrag(nextDrag);
    e.currentTarget.setPointerCapture(e.pointerId);
  };

  const movePaletteDrag = (e: ReactPointerEvent<HTMLButtonElement>) => {
    if (!paletteDragRef.current) return;
    const nextDrag = {
      ...paletteDragRef.current,
      x: e.clientX,
      y: e.clientY,
    };
    paletteDragRef.current = nextDrag;
    setPaletteDrag(nextDrag);
  };

  const finishPaletteDrag = (e: ReactPointerEvent<HTMLButtonElement>) => {
    const activeDrag = paletteDragRef.current;
    paletteDragRef.current = null;
    setPaletteDrag(null);

    if (e.currentTarget.hasPointerCapture(e.pointerId)) {
      e.currentTarget.releasePointerCapture(e.pointerId);
    }
    if (!activeDrag || !decorCanvasRef.current) return;

    const box = decorCanvasRef.current.getBoundingClientRect();
    const droppedOnStrip =
      e.clientX >= box.left &&
      e.clientX <= box.right &&
      e.clientY >= box.top &&
      e.clientY <= box.bottom;

    if (!droppedOnStrip) return;

    const size = activeDrag.src ? IMAGE_STICKER_SIZE : EMOJI_STICKER_SIZE;
    const x = ((e.clientX - box.left) / box.width) * STRIP_W;
    const y = ((e.clientY - box.top) / box.height) * STRIP_H;
    setStickers((previous) => [
      ...previous,
      {
        id: Date.now() + Math.random(),
        emoji: activeDrag.emoji,
        src: activeDrag.src,
        x: Math.min(STRIP_W - size / 2, Math.max(size / 2, x)),
        y: Math.min(STRIP_H - size / 2, Math.max(size / 2, y)),
        size,
      },
    ]);
  };

  return {
    onPointerDown,
    onPointerMove,
    onPointerUp,
    startPaletteDrag,
    movePaletteDrag,
    finishPaletteDrag,
  };
}
