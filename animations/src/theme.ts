import { loadFont } from "@remotion/fonts";
import { staticFile } from "remotion";

// The blog's design tokens (diagram roles), so the animation matches the D2
// diagrams. "site" reads them from the page's CSS variables (the kernel
// colours are defined next to the stepper's styles in prose.css), so it
// follows the reader's theme; "light" and "dark" are the same values, fixed.
export type Theme = "light" | "dark" | "site";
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
  site: {
    ground: "var(--sl-color-diagram-ground)", group: "var(--sl-color-diagram-group)",
    text: "var(--sl-color-diagram-text)", label: "var(--sl-color-diagram-label)",
    line: "var(--sl-color-diagram-line)", highlight: "var(--sl-color-diagram-highlight)",
    border: "var(--sl-color-panel-border)",
    kernel: "var(--anim-kernel)", kernelLine: "var(--anim-kernel-line)",
  },
};
export type Palette = (typeof palette)["light"];

// Only for rendering: on the blog the page has the fonts already.
export const loadFonts = () => Promise.all([
  loadFont({ family: "Geist", url: staticFile("Geist-wght.woff2"), weight: "100 900" }),
  loadFont({ family: "Geist Mono", url: staticFile("GeistMono-wght.woff2"), weight: "100 900" }),
]);
export const SANS = "Geist, sans-serif";
export const MONO = "'Geist Mono', monospace";
