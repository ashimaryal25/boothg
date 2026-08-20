import type { Metadata, Viewport } from "next";
import { Geist, Geist_Mono } from "next/font/google";
import "react-simple-keyboard/build/css/index.css";
import "./globals.css";
import { KioskGuard } from "@/components/KioskGuard";

const geistSans = Geist({
  variable: "--font-geist-sans",
  subsets: ["latin"],
});

const geistMono = Geist_Mono({
  variable: "--font-geist-mono",
  subsets: ["latin"],
});

export const metadata: Metadata = {
  title: "CardifyBooth | Gettysburg College Edition",
  description: "Photo booth kiosk that turns Gettysburg College portraits into collectible cards.",
};

// Kiosk zoom lock. Without this, Next falls back to its default viewport, which
// still permits pinch- and double-tap-zoom. On the touch display a stray
// two-finger gesture (e.g. a sticker-resize pinch that misses the canvas) zoomed
// the whole page, clipping the "Customize" heading and the Continue button. A
// fixed scale with user scaling off makes the browser refuse those zoom gestures.
export const viewport: Viewport = {
  width: "device-width",
  initialScale: 1,
  minimumScale: 1,
  maximumScale: 1,
  userScalable: false,
};

export default function RootLayout({
  children,
}: Readonly<{
  children: React.ReactNode;
}>) {
  return (
    <html
      lang="en"
      className={`${geistSans.variable} ${geistMono.variable} h-full`}
    >
      <body className="min-h-full antialiased">
        <KioskGuard />
        {children}
      </body>
    </html>
  );
}
