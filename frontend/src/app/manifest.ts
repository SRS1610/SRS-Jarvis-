import type { MetadataRoute } from "next";

// Makes Argus installable: on a phone it opens from the home screen, full screen, like an app.
// Served at /manifest.webmanifest without a sign-in, as browsers fetch it without cookies.
export default function manifest(): MetadataRoute.Manifest {
  return {
    id: "/",
    name: "Argus",
    short_name: "Argus",
    description: "Your private AI chief of staff.",
    start_url: "/",
    scope: "/",
    display: "standalone",
    orientation: "portrait",
    background_color: "#030a15",
    theme_color: "#030a15",
    categories: ["productivity"],
    icons: [
      { src: "/icons/icon-192.png", sizes: "192x192", type: "image/png", purpose: "any" },
      { src: "/icons/icon-512.png", sizes: "512x512", type: "image/png", purpose: "any" },
      { src: "/icons/icon-maskable-512.png", sizes: "512x512", type: "image/png", purpose: "maskable" },
    ],
    shortcuts: [
      { name: "Inbox", url: "/inbox", icons: [{ src: "/icons/icon-192.png", sizes: "192x192" }] },
      { name: "Today's plan", url: "/plan", icons: [{ src: "/icons/icon-192.png", sizes: "192x192" }] },
      { name: "Calendar", url: "/calendar", icons: [{ src: "/icons/icon-192.png", sizes: "192x192" }] },
    ],
  };
}
