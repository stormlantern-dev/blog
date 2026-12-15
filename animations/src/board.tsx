// A board: lanes (the program, the runtime, the kernel, a worker, memory)
// with boxes that appear, change and leave step by step. An animation is
// data: scenes of lanes, items and step texts. On a wide frame the lanes
// are columns; on a tall one they are bands, two boxes to a row.
import React from "react";
import {
  AbsoluteFill, Easing, Sequence, continueRender, delayRender, interpolate, useCurrentFrame,
} from "remotion";
import { MONO, Palette, SANS, Theme, loadFonts, palette } from "./theme";

export const S = 90; // frames per step
const ease = Easing.inOut(Easing.cubic);
const ramp = (f: number, from: number, len = 15) =>
  interpolate(f, [from, from + len], [0, 1], { extrapolateLeft: "clamp", extrapolateRight: "clamp", easing: ease });
const at = (step: number) => step * S + 10;

export type Kind = "program" | "runtime" | "kernel" | "memory" | "engine";
export type Item = {
  lane: number; slot: number; label: string;
  // A fixed note, or notes that change: [step, text] pairs.
  sub?: string | [number, string][];
  kind?: Kind;          // defaults to the lane's kind
  in?: number;          // step it appears in (default 0)
  out?: number;         // step it leaves in
  hot?: [number, number];   // steps it is highlighted, inclusive
  dim?: [number, number];   // steps it is greyed
  warn?: [number, number];  // steps it is marked as a problem
};
export type Scene = { title: string; lanes: { name: string; kind: Kind }[]; items: Item[]; steps: string[] };
export type Shape = "wide" | "tall";

export type Sizes = Record<Shape, { w: number; h: number; hBare: number }>;
// The frame is as tall as the fullest scene needs; captions, when drawn in
// the frame, go below that.
const sizesFor = (scenes: Scene[]): Sizes => {
  const rowsWide = Math.max(...scenes.flatMap((sc) => sc.items.map((i) => i.slot + 1)));
  const tall = Math.max(...scenes.map((sc) => 92 + sc.lanes.reduce((y, _, l) => {
    const rows = Math.max(1, ...sc.items.filter((i) => i.lane === l).map((i) => Math.floor(i.slot / 2) + 1));
    return y + 40 + rows * 88 + 14;
  }, 0)));
  const wideBare = 146 + rowsWide * 94 + 24, tallBare = tall + 16;
  return { wide: { w: 1280, hBare: wideBare, h: wideBare + 110 }, tall: { w: 720, hBare: tallBare, h: tallBare + 150 } };
};

type Geo = { x: number; y: number; w: number; h: number };
const geo = (shape: Shape, lanes: number) => {
  if (shape === "wide") {
    const gap = 28, left = 56, lw = (1280 - 2 * left - gap * (lanes - 1)) / lanes;
    return {
      lane: (l: number): Geo => ({ x: left + l * (lw + gap), y: 96, w: lw, h: 40 }),
      item: (l: number, s: number): Geo => ({ x: left + l * (lw + gap), y: 146 + s * 94, w: lw, h: 82 }),
      f: { title: 38, lane: 22, label: 27, sub: 20, cap: 29 }, titleY: 30, left,
    };
  }
  const left = 30, iw = (720 - 2 * left - 14) / 2;
  // Bands sized by how many rows each needs; set per scene below.
  return {
    lane: (l: number): Geo => ({ x: left, y: 0, w: 720 - 2 * left, h: 34 + l * 0 }),
    item: (_l: number, s: number): Geo => ({ x: left + (s % 2) * (iw + 14), y: Math.floor(s / 2) * 88, w: iw, h: 78 }),
    f: { title: 38, lane: 24, label: 30, sub: 23, cap: 31 }, titleY: 26, left,
  };
};

const SceneView: React.FC<{ p: Palette; scene: Scene; shape: Shape; captions: boolean; capY: number }> = ({ p, scene, shape, captions, capY }) => {
  const f = useCurrentFrame();
  const g = geo(shape, scene.lanes.length);
  const step = Math.min(scene.steps.length - 1, Math.floor(f / S));
  const fill = (k: Kind) => k === "kernel" ? p.kernel : k === "runtime" || k === "engine" ? p.group : p.ground;
  const edge = (k: Kind) => k === "kernel" ? p.kernelLine : p.line;
  // Tall: each lane is a band below the previous one, as high as its rows.
  const bandTop: number[] = [];
  if (shape === "tall") {
    let y = 92;
    scene.lanes.forEach((_, l) => {
      bandTop[l] = y;
      const rows = Math.max(1, ...scene.items.filter((i) => i.lane === l).map((i) => Math.floor(i.slot / 2) + 1));
      y += 40 + rows * 88 + 14;
    });
  }
  const place = (l: number, s: number): Geo => {
    const b = g.item(l, s);
    return shape === "tall" ? { ...b, y: bandTop[l] + 40 + b.y } : b;
  };
  const inRange = (r?: [number, number]) => !!r && step >= r[0] && step <= r[1];
  return (
    <>
      <div style={{ position: "absolute", left: g.left, top: g.titleY, fontFamily: SANS, fontSize: g.f.title, fontWeight: 700, color: p.text }}>
        {scene.title}
      </div>
      {scene.lanes.map((lane, l) => {
        const b = shape === "tall" ? { ...g.lane(l), y: bandTop[l] } : g.lane(l);
        return (
          <div key={l} style={{
            position: "absolute", left: b.x, top: b.y, width: b.w, fontFamily: SANS, fontSize: g.f.lane,
            fontWeight: 600, color: p.label, borderBottom: `2px solid ${p.border}`, paddingBottom: 6,
          }}>{lane.name}</div>
        );
      })}
      {scene.items.map((it, n) => {
        const k = it.kind ?? scene.lanes[it.lane].kind;
        const a = ramp(f, it.in ? at(it.in) : n * 4);
        const o = it.out === undefined ? 0 : ramp(f, at(it.out));
        if (a <= 0 || o >= 1) return null;
        const hot = inRange(it.hot), warn = inRange(it.warn), dim = inRange(it.dim);
        let sub = typeof it.sub === "string" ? it.sub : undefined;
        if (Array.isArray(it.sub)) for (const [s, t] of it.sub) if (step >= s && f >= at(s)) sub = t;
        const b = place(it.lane, it.slot);
        const accent = hot || warn ? p.highlight : edge(k);
        return (
          <div key={n} style={{
            position: "absolute", left: b.x, top: b.y, width: b.w, height: b.h, boxSizing: "border-box",
            transform: `translateY(${(1 - a) * -24 + o * -24}px)`, opacity: a * (1 - o) * (dim ? 0.45 : 1),
            background: fill(k), borderRadius: 10,
            border: `${hot || warn ? 4 : 2}px ${k === "runtime" || k === "engine" ? "dashed" : "solid"} ${accent}`,
            padding: shape === "tall" ? "4px 12px" : "8px 16px", display: "flex", flexDirection: "column", justifyContent: "center", overflow: "hidden",
          }}>
            <div style={{ fontFamily: MONO, fontSize: g.f.label, fontWeight: 600, color: hot || warn ? p.highlight : p.text, whiteSpace: "nowrap" }}>
              {warn ? "⚠ " : ""}{it.label}
            </div>
            {sub ? <div style={{ fontFamily: SANS, fontSize: g.f.sub, color: p.label, marginTop: 2, whiteSpace: "nowrap" }}>{sub}</div> : null}
          </div>
        );
      })}
      {captions ? (
        <div style={{ position: "absolute", left: g.left, right: g.left, top: capY, fontFamily: SANS, fontSize: g.f.cap, lineHeight: 1.3, color: p.text, opacity: ramp(f, step * S, 10) }}>
          {scene.steps[step]}
        </div>
      ) : null}
    </>
  );
};

// One animation from its scenes. Returns the component, its length and its
// steps as frame ranges, as the stepper and the compositions need them.
export function board(scenes: Scene[]) {
  const starts: number[] = [];
  let total = 0;
  for (const sc of scenes) { starts.push(total); total += sc.steps.length * S; }
  const sizes = sizesFor(scenes);
  const steps = scenes.flatMap((sc, i) => sc.steps.map((text, k) => ({ from: starts[i] + k * S, to: starts[i] + (k + 1) * S - 1, text })));
  const Component: React.FC<{ theme: Theme; shape: Shape; captions?: boolean }> = ({ theme, shape, captions = true }) => {
    const [handle] = React.useState(() => (theme === "site" ? null : delayRender("fonts")));
    React.useEffect(() => { if (handle !== null) loadFonts().then(() => continueRender(handle)); }, [handle]);
    const p = palette[theme];
    return (
      <AbsoluteFill style={{ background: p.ground }}>
        {scenes.map((sc, i) => (
          <Sequence key={i} from={starts[i]} durationInFrames={sc.steps.length * S}>
            <SceneView p={p} scene={sc} shape={shape} captions={captions} capY={sizes[shape].hBare + 8} />
          </Sequence>
        ))}
      </AbsoluteFill>
    );
  };
  return { Component, frames: total, steps, sizes };
}
