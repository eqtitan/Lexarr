import type { MetadataRoute } from "next";

/**
 * Web app manifest: lets people add Lexarr to their phone's home screen and
 * open it full-screen like an app. Served at /manifest.webmanifest, and
 * Next.js links it from every page.
 */
export default function manifest(): MetadataRoute.Manifest {
  return {
    name: "Lexarr",
    short_name: "Lexarr",
    description: "Request movies, shows, music and books",
    start_url: "/",
    scope: "/",
    display: "standalone",
    background_color: "#0f0f0f",
    theme_color: "#0f0f0f",
    icons: [
      { src: "/icons/icon-192.png", sizes: "192x192", type: "image/png" },
      { src: "/icons/icon-512.png", sizes: "512x512", type: "image/png" },
      {
        src: "/icons/icon-512.png",
        sizes: "512x512",
        type: "image/png",
        purpose: "maskable",
      },
    ],
  };
}
