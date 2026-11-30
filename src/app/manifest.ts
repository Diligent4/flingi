import type { MetadataRoute } from "next";

/** Lets people add Flingi to their phone's home screen with its own name, icon and colours. */
export default function manifest(): MetadataRoute.Manifest {
  return {
    name: "Flingi",
    short_name: "Flingi",
    description: "What our team is up to.",
    start_url: "/",
    display: "standalone",
    background_color: "#f5f3ee",
    theme_color: "#f5f3ee",
    icons: [
      { src: "/icon-192.png", sizes: "192x192", type: "image/png" },
      { src: "/icon-512.png", sizes: "512x512", type: "image/png" },
    ],
  };
}
