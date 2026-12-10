import type { Metadata, Viewport } from "next";
import { GeistMono } from "geist/font/mono";
import { GeistSans } from "geist/font/sans";
import { headers } from "next/headers";
import type { ReactNode } from "react";
import "./globals.css";
import { Providers } from "./providers";

export const metadata: Metadata = {
  title: { default: "Argus", template: "%s · Argus" },
  description: "Your private AI chief of staff.",
  robots: { index: false, follow: false },
  applicationName: "Argus",
  // On an iPhone, "Add to Home Screen" opens Argus full screen, under a dark status bar.
  appleWebApp: { capable: true, title: "Argus", statusBarStyle: "black" },
  formatDetection: { telephone: false, email: false, address: false },
};

export const viewport: Viewport = {
  width: "device-width",
  initialScale: 1,
  viewportFit: "cover",
  themeColor: "#030a15",
};

// Runs before first paint so the chosen theme never flashes. The owner's saved preference is
// mirrored to localStorage after sign-in.
const THEME_SCRIPT = `(function(){try{var d=document.documentElement,t=localStorage.getItem("jarvis-theme")||"dark";if(t==="system")t=matchMedia("(prefers-color-scheme: light)").matches?"light":"dark";d.dataset.theme=t;if(localStorage.getItem("jarvis-motion")==="reduced")d.dataset.motion="reduced"}catch(e){}})()`;

export default async function RootLayout({ children }: { children: ReactNode }) {
  // Reading the nonce also makes every page render per request, which the CSP needs.
  const nonce = (await headers()).get("x-nonce") ?? undefined;
  return (
    <html lang="en" data-theme="dark" className={`${GeistSans.variable} ${GeistMono.variable}`} suppressHydrationWarning>
      <head>
        <script nonce={nonce} dangerouslySetInnerHTML={{ __html: THEME_SCRIPT }} />
      </head>
      <body>
        <a
          href="#main"
          className="fixed left-3 top-3 z-[100] -translate-y-20 rounded-md bg-accent px-4 py-2 font-medium text-accent-ink focus:translate-y-0"
        >
          Skip to content
        </a>
        <Providers>{children}</Providers>
      </body>
    </html>
  );
}
