"use client";

// Talks to the CRT "mirror" window through the /api/mirror relay: POSTs
// countdown / capture-request messages and polls for the captured photo.
// Extracted from PhotoCollage.tsx (the orchestrator) into its own hook so the
// camera communication is self-contained and the orchestrator stays readable.

import { useCallback, useEffect, useRef } from "react";
import { captureDevPhoto, isDevCamera } from "@/lib/dev-camera";

type MirrorEvent = Record<string, unknown> & { id?: number };

/**
 * Send/poll side of the camera relay. `requestMirrorPhoto()` resolves with the
 * photo the mirror window captured (or null after a 5s timeout). On a laptop
 * without the mirror window it falls back to the shared dev-camera stream.
 */
export function useMirrorRelay() {
  const lastRelayIdRef = useRef(0);
  const captureResolversRef = useRef(new Map<string, (photo: string | null) => void>());

  const sendToMirror = useCallback((message: Record<string, unknown>) => {
    void fetch("/api/mirror", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ target: "mirror", ...message }),
    }).catch(() => {});
  }, []);

  const stopCamera = useCallback(() => {
    sendToMirror({ type: "countdown", value: 0 });
  }, [sendToMirror]);

  const requestMirrorPhoto = useCallback(
    () =>
      new Promise<string | null>((resolve) => {
        // Laptop testing: capture straight from the shared stream instead of
        // asking the mirror window, which isn't running.
        if (isDevCamera()) {
          resolve(captureDevPhoto());
          return;
        }

        const requestId = crypto.randomUUID();
        const timeout = window.setTimeout(() => {
          captureResolversRef.current.delete(requestId);
          resolve(null);
        }, 5000);

        captureResolversRef.current.set(requestId, (photo) => {
          window.clearTimeout(timeout);
          captureResolversRef.current.delete(requestId);
          resolve(photo);
        });
        sendToMirror({ type: "capture-request", requestId });
      }),
    [sendToMirror],
  );

  useEffect(() => {
    let cancelled = false;
    const captureResolvers = captureResolversRef.current;

    const poll = async () => {
      try {
        const response = await fetch(`/api/mirror?role=kiosk&since=${lastRelayIdRef.current}`, {
          cache: "no-store",
        });
        const data = (await response.json()) as { events?: MirrorEvent[] };
        for (const event of data.events ?? []) {
          lastRelayIdRef.current = Math.max(lastRelayIdRef.current, event.id ?? 0);
          if (
            event.type === "captured-photo" &&
            typeof event.requestId === "string" &&
            typeof event.dataUrl === "string"
          ) {
            captureResolversRef.current.get(event.requestId)?.(event.dataUrl);
          }
        }
      } catch {}

      if (!cancelled) window.setTimeout(poll, 200);
    };

    void poll();
    return () => {
      cancelled = true;
      captureResolvers.forEach((resolve) => resolve(null));
      captureResolvers.clear();
      stopCamera();
    };
  }, [stopCamera]);

  return { sendToMirror, stopCamera, requestMirrorPhoto };
}
