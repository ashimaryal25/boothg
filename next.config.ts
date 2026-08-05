import type { NextConfig } from "next";

const nextConfig: NextConfig = {
  turbopack: {
    root: __dirname,
  },
  async headers() {
    return [
      {
        // The leaderboard snapshot is rewritten by the API on every save, so the
        // browser must always re-read it instead of serving a stale cached copy.
        source: "/ghost-runner/leaderboard.json",
        headers: [{ key: "Cache-Control", value: "no-store" }],
      },
      {
        // Ghost Runner's media never changes between builds and the booth warms it
        // into the browser cache at boot, so the game only re-fetches on a miss.
        source: "/ghost-runner/Assets/:path*",
        headers: [{ key: "Cache-Control", value: "public, max-age=31536000, immutable" }],
      },
      {
        // Versioned game entry files (game.js is bumped with ?v= on each release);
        // a day-long cache is safe and keeps the on-tap load snappy.
        source: "/ghost-runner/:path*",
        headers: [{ key: "Cache-Control", value: "public, max-age=86400" }],
      },
    ];
  },
};

export default nextConfig;
