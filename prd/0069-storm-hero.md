# Storm hero: rain and lightning over the home hero

- **Status:** Proposed
- **Date:** 2026-12-02
- **Tracking issue:** #69, which holds the test plan and the verification record

## Summary

The home page opens on a still photo: a lantern on a pier, a stormy sea, a
lighthouse on the horizon. This sets that storm in motion. A WebGL layer
draws the photo itself, with the same teal duotone the static image gets,
and adds rain falling in a few depth layers, raindrops on the "lens" that
bend the photo behind them, an animated flame in the lantern, and now and then
a lightning strike over the sea. The static image stays underneath as the
fallback, and anyone who asks their system for less motion gets only that.

## Decision this enables

Whether a decorative animation belongs on a blog whose pages are otherwise
static and script-light, and if so, on what terms: how heavy it may be, how
it behaves for readers who are sensitive to motion or flashing light, and
what happens on devices that cannot run it.

## Goals

- **G1.** The first screen of the blog feels like the storm it shows.
- **G2.** It costs the reader almost nothing: one small script on the home
  page only, no dependency, no layout shift, no work while it is out of view.
- **G3.** Nobody is harmed or distracted against their will: reduced motion
  is respected, flashes stay far from seizure thresholds, and motion can be
  paused.
- **G4.** Where WebGL is missing or fails, the page looks exactly as it does
  today.

## Non-goals

- **Sound.** No thunder; autoplaying audio is out.
- **Weather on other pages** (posts, tags, 404). The hero is home-only.
- **Real weather data** ("it rains in Amsterdam, so it rains here").
- **A 3D scene, three.js or any library.** A single fragment shader is
  enough for a 2D image effect, and a library would multiply the page weight.
- **Interaction** (drops following the pointer, clicking for lightning).
  Possible later; not needed for G1.

## Constraints and evidence

- The hero is a full-bleed `<section class="hero">` at a fixed 8:3 aspect
  ratio holding one 2400×953 JPEG with `object-fit: cover`. The canvas must
  reproduce that cover crop exactly, so switching from image to canvas does
  not move anything.
- The teal duotone is an SVG filter (`#sl-duotone-teal`, in `BaseLayout`):
  luminance through a three-stop table, dark teal → mid teal → warm orange.
  Applying that filter to the canvas would turn lightning (brighter pixels)
  orange, so the shader does its own grade: the storm stays teal and only
  what is warm in the photo (the lantern) takes the orange end, and the
  lightning light is added after it, in a cool tint. The filter itself
  turned out never to have applied: its `feFunc` elements lacked
  `type="table"`, so browsers rendered plain greyscale. That is fixed here.
- **Software WebGL** (SwiftShader, llvmpipe: no GPU, as in VMs and headless
  browsers) runs the shader on the CPU; in headless Chromium it took about
  four cores. Such renderers get the static image.
- **WCAG 2.3.1 (Three Flashes or Below Threshold):** no more than three
  flashes in any one second. A strike here is two pulses within ~0.2 s, then
  a slow fade, at most one strike per 7 s, and the brightness lift is capped
  (see R4), so no frame goes white.
- **WCAG 2.2.2 (Pause, Stop, Hide):** moving content that starts by itself
  and lasts more than five seconds next to other content needs a way to
  pause it, decorative or not. Hence a visible pause control.
- **`prefers-reduced-motion: reduce`** is a direct request; under it the
  canvas is never shown.

## What was ruled out

- **CSS or SVG rain over the `<img>`.** Streaks are possible, but drops that
  refract the photo and light that falls *on* the scene need the photo as a
  texture in a shader.
- **A pre-rendered video loop.** Heavier than the photo itself, visibly
  loops, and cannot follow the duotone or randomise lightning.
- **WebGL2-only.** WebGL1 is enough for one texture and one shader, and it
  runs on more devices.

## Requirements

| # | Requirement | Fit criterion |
|---|---|---|
| R1 | With WebGL, the hero shows the photo with animated rain, lens drops and occasional lightning, in the site's duotone. | Canvas and static image line up exactly at every viewport width; no shift when the canvas fades in. |
| R2 | Without WebGL, or when context creation, shader compilation or image loading fails, or the context is lost, the static image shows. | Disable WebGL in the browser: the page matches `main`, console has no errors. |
| R3 | Under reduced motion, no animation and no flashes. | With the preference on, no canvas is shown; toggling it at runtime stops or starts the effect without a reload. |
| R4 | Lightning is safe for photosensitive readers. | ≤ 2 pulses per strike, ≥ 7 s between strikes, brightness lift ≤ 0.35 of the way to a pale tint, never a white frame. |
| R5 | A visible control pauses and resumes all motion. | A keyboard-focusable button on the hero; paused state kept in `sessionStorage` only after the reader uses it. |
| R6 | No work while out of view. | No `requestAnimationFrame` loop while the hero is off-screen or the tab is hidden. |
| R7 | Small and local. | Script on the home page only, < 5 KB gzipped, no dependency; CLS 0. |
| R8 | Smooth on modest hardware. | Backing store capped at 1.5× device pixels and 2000 px wide; no dropped frames in 10 s at 4× CPU throttling on desktop. |
| R9 | Fits both themes. | Checked in light and dark. |
| R10 | No storm without a GPU. | With software WebGL (`failIfMajorPerformanceCaveat`, or a SwiftShader/llvmpipe renderer), the static image shows and the CPU stays idle. |
