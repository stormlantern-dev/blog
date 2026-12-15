import { loadFont } from "@remotion/fonts";
import { staticFile } from "remotion";

// The blog's design tokens (diagram roles), so the video matches the D2
// diagrams in each theme.
export type Theme = "light" | "dark";
export const palette = {
  light: {
    ground: "#ffffff", group: "#fafaf7", text: "#0d0d0d", label: "#6e6e6e",
    line: "#787878", highlight: "#b35400", border: "#e0e0dd",
    kernel: "#e8f3f3", kernelLine: "#338384",
  },
  dark: {
    ground: "#0e2528", group: "#163336", text: "#ffffff", label: "#a3a3a0",
    line: "#a3a3a0", highlight: "#ffa055", border: "#1f4346",
    kernel: "#00373a", kernelLine: "#64a5a6",
  },
};
export type Palette = (typeof palette)["light"];

export const fonts = Promise.all([
  loadFont({ family: "Geist", url: staticFile("Geist-wght.woff2"), weight: "100 900" }),
  loadFont({ family: "Geist Mono", url: staticFile("GeistMono-wght.woff2"), weight: "100 900" }),
]);
export const SANS = "Geist, sans-serif";
export const MONO = "'Geist Mono', monospace";
