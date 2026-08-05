// Shared types for the photo-strip collage flow. Kept in one module so the
// orchestrator (PhotoCollage) and the four view components agree on shapes
// without each re-declaring them.

export type CollageView = "layout" | "camera" | "decor" | "final";
export type FilterName = "none" | "traditional" | "sepia" | "soft" | "y2k" | "vivid";

// A sticker is either an emoji (drawn as text) or an image (`src` set, drawn
// from a preloaded PNG). `size` is the glyph font-size for emoji and the
// bounding-box longest side for images.
export type Sticker = {
  id: number;
  emoji: string;
  x: number;
  y: number;
  size: number;
  src?: string;
};

export type PaletteDrag = { emoji: string; x: number; y: number; src?: string };

export type PhotoCollageProps = {
  /** Return to the app's home (the 4-quadrant chooser). */
  onExit: () => void;
  /**
   * Signals "still in use" to the shell's idle timer. Needed because during the
   * countdown the guest is posing, not tapping, so no pointer/key events fire
   * and the booth would otherwise reset to home mid-session.
   */
  onActivity?: () => void;
};
