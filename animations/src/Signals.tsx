import React from "react";
import {
  AbsoluteFill, Easing, Sequence, continueRender, delayRender, interpolate, useCurrentFrame,
} from "remotion";
import { MONO, Palette, SANS, Theme, loadFonts, palette } from "./theme";

// Signal delivery, three scenes: ordinary Linux, this machine, and a loop
// that makes no system calls. 30 fps. Every scene is a row of equal steps:
// the step's action happens in its first second or so, then it holds, so a
// step can be played on a loop by itself (the stepper on the blog does).
const S = 90;
const T = (k: number, off = 0) => k * S + off;
type Step = [number, string];
const stepsA: Step[] = [
  [T(0), "A program is running."],
  [T(1), "Ctrl-C: the kernel sends the process SIGINT."],
  [T(2), "The kernel saves the registers on the program's stack…"],
  [T(3), "…and points the instruction pointer at the handler."],
  [T(4), "The handler returns to a stub that calls rt_sigreturn: the registers come back."],
];
const stepsB: Step[] = [
  [T(0), "The program reads from the terminal. Each layer is a call on the same stack."],
  [T(1), "No input yet: the kernel parks the worker."],
  [T(2), "Ctrl-C wakes the task. On its way out, the kernel finds SIGINT pending."],
  [T(3), "The kernel calls the handler as a function, on top of the system call."],
  [T(4), "The handler returns into the kernel, which restores the signal mask."],
  [T(5), "Without SA_RESTART, the read returns EINTR, and the program carries on."],
];
const stepsC: Step[] = [
  [T(0), "This program only computes, and makes no system calls."],
  [T(1), "SIGINT is pending, but the kernel only runs when the program calls it."],
  [T(2), "Nothing reaches the loop. Only reloading the page stops it."],
];
const A = stepsA.length * S, B = stepsB.length * S, C = stepsC.length * S;
export const SIGNALS_FRAMES = A + B + C;
// Every step as a frame range of the whole animation, with its text.
export const SIGNALS_STEPS = ([[0, stepsA], [A, stepsB], [A + B, stepsC]] as [number, Step[]][])
  .flatMap(([at, steps]) => steps.map(([from, text]) => ({ from: at + from, to: at + from + S - 1, text })));

const ease = Easing.inOut(Easing.cubic);
const ramp = (f: number, from: number, len = 15) =>
  interpolate(f, [from, from + len], [0, 1], { extrapolateLeft: "clamp", extrapolateRight: "clamp", easing: ease });

type Layer = "program" | "runtime" | "kernel" | "handler" | "saved";

// --- geometry: a call stack that grows upwards ---------------------------
// Two layouts: wide (16:9, for the column on a desktop) and tall (4:5, for a
// phone, with larger type).
export type Shape = "wide" | "tall";
type L = {
  w: number; h: number; hBare: number; sx: number; sw: number; bh: number; gap: number; base: number;
  kx: number; kw: number; ky: number; px: number; pw: number; pTopA: number; pTopC: number;
  titleTop: number; capTop: number; capRight: number;
  fTitle: number; fLabel: number; fSub: number; fTag: number; fCap: number; fSmall: number; fValue: number; fPill: number;
};
export const layouts: Record<Shape, L> = {
  wide: {
    w: 1280, h: 720, hBare: 640, sx: 110, sw: 540, bh: 72, gap: 12, base: 516,
    kx: 820, kw: 360, ky: 470, px: 820, pw: 360, pTopA: 200, pTopC: 230,
    titleTop: 36, capTop: 652, capRight: 100,
    fTitle: 38, fLabel: 28, fSub: 21, fTag: 19, fCap: 29, fSmall: 20, fValue: 28, fPill: 24,
  },
  tall: {
    w: 720, h: 900, hBare: 760, sx: 36, sw: 648, bh: 84, gap: 12, base: 500,
    kx: 36, kw: 316, ky: 636, px: 368, pw: 316, pTopA: 636, pTopC: 636,
    titleTop: 30, capTop: 772, capRight: 36,
    fTitle: 40, fLabel: 34, fSub: 25, fTag: 24, fCap: 31, fSmall: 24, fValue: 30, fPill: 28,
  },
};
const LCtx = React.createContext<L>(layouts.wide);
const useL = () => React.useContext(LCtx);
const slotY = (L: L, i: number) => L.base - i * (L.bh + L.gap);

const Box: React.FC<{
  p: Palette; f: number; slot: number; layer: Layer; label: string; sub?: string;
  at: number; out?: number; dim?: number; ring?: number;
}> = ({ p, f, slot, layer, label, sub, at, out, dim = 0, ring = 0 }) => {
  const L = useL();
  const a = ramp(f, at);
  const o = out === undefined ? 0 : ramp(f, out);
  if (a <= 0 || o >= 1) return null;
  const hot = layer === "handler";
  const kern = layer === "kernel" || layer === "saved";
  const fill = kern ? p.kernel : layer === "runtime" ? p.group : p.ground;
  const edge = hot ? p.highlight : kern ? p.kernelLine : p.line;
  const tag = layer === "handler" ? "program: handler" : layer === "saved" ? "kernel wrote this" : layer;
  return (
    <div style={{
      position: "absolute", left: L.sx, width: L.sw, top: slotY(L, slot), height: L.bh,
      transform: `translateY(${(1 - a) * -40 + o * -40}px)`,
      opacity: a * (1 - o) * (1 - 0.45 * dim),
      background: fill, borderRadius: 10, boxSizing: "border-box",
      border: `${hot || ring ? 4 : 2}px ${layer === "runtime" ? "dashed" : "solid"} ${ring ? p.highlight : edge}`,
      display: "flex", alignItems: "center", padding: "0 22px", gap: 16,
    }}>
      <div style={{ flex: 1 }}>
        <div style={{ fontFamily: MONO, fontSize: L.fLabel, fontWeight: 600, color: hot ? p.highlight : p.text }}>{label}</div>
        {sub ? <div style={{ fontFamily: SANS, fontSize: L.fSub, color: p.label, marginTop: 2 }}>{sub}</div> : null}
      </div>
      <div style={{ fontFamily: SANS, fontSize: L.fTag, color: p.label }}>{tag}</div>
    </div>
  );
};

const Title: React.FC<{ p: Palette; text: string }> = ({ p, text }) => {
  const L = useL();
  return <div style={{ position: "absolute", left: L.sx, top: L.titleTop, fontFamily: SANS, fontSize: L.fTitle, fontWeight: 700, color: p.text }}>{text}</div>;
};

const Caption: React.FC<{ p: Palette; f: number; steps: [number, string][] }> = ({ p, f, steps }) => {
  const L = useL();
  let i = -1;
  steps.forEach(([at], k) => { if (f >= at) i = k; });
  if (i < 0) return null;
  const a = ramp(f, steps[i][0], 10);
  return (
    <div style={{
      position: "absolute", left: L.sx, right: L.capRight, top: L.capTop, fontFamily: SANS, fontSize: L.fCap, lineHeight: 1.3,
      color: p.text, opacity: a,
    }}>{steps[i][1]}</div>
  );
};

const StackLabel: React.FC<{ p: Palette; text: string }> = ({ p, text }) => {
  const L = useL();
  return <div style={{ position: "absolute", left: L.sx, top: L.base + L.bh + 10, fontFamily: SANS, fontSize: L.fSmall, color: p.label }}>{text}</div>;
};

// The terminal in the page, with a Ctrl-C key that lights up when pressed.
const Terminal: React.FC<{ p: Palette; f: number; press: number }> = ({ p, f, press }) => {
  const L = useL();
  const lit = f >= press && f < press + 14;
  return (
    <div style={{
      position: "absolute", left: L.kx, top: L.ky, width: L.kw, height: 104, boxSizing: "border-box",
      border: `2px solid ${p.line}`, borderRadius: 10, background: p.group,
      display: "flex", alignItems: "center", justifyContent: "space-between", padding: "0 22px",
    }}>
      <div style={{ fontFamily: SANS, fontSize: L.fSmall, color: p.label }}>terminal<br />in the page</div>
      <div style={{
        fontFamily: MONO, fontSize: L.fValue - 2, fontWeight: 600, padding: "10px 16px", borderRadius: 8,
        border: `2px solid ${lit ? p.highlight : p.line}`, color: lit ? p.ground : p.text,
        background: lit ? p.highlight : p.ground, transform: `translateY(${lit ? 3 : 0}px)`,
      }}>Ctrl-C</div>
    </div>
  );
};

// SIGINT as a pill that travels from the key to a target point.
const Signal: React.FC<{ p: Palette; f: number; from: number; to: number; tx: number; ty: number; gone?: number }> =
  ({ p, f, from, to, tx, ty, gone }) => {
    const L = useL();
    if (f < from) return null;
    const t = interpolate(f, [from, to], [0, 1], { extrapolateLeft: "clamp", extrapolateRight: "clamp", easing: ease });
    const x0 = L.kx + L.kw - 110, y0 = L.ky - 10;
    const fade = gone === undefined ? 0 : ramp(f, gone, 10);
    if (fade >= 1) return null;
    return (
      <div style={{
        position: "absolute", left: x0 + (tx - x0) * t, top: y0 + (ty - y0) * t, opacity: 1 - fade,
        transform: "translate(-50%, -50%)", fontFamily: MONO, fontSize: L.fPill, fontWeight: 700,
        color: p.ground, background: p.highlight, borderRadius: 999, padding: "6px 16px",
      }}>SIGINT</div>
    );
  };

// A small labelled panel on the right.
const Panel: React.FC<{ p: Palette; top: number; label: string; value: string; hot?: boolean; opacity?: number; kernel?: boolean; note?: string }> =
  ({ p, top, label, value, hot, opacity = 1, kernel, note }) => {
    const L = useL();
    return <div style={{
      position: "absolute", left: L.px, top, width: L.pw, boxSizing: "border-box", opacity,
      border: `${hot ? 4 : 2}px solid ${hot ? p.highlight : kernel ? p.kernelLine : p.line}`,
      borderRadius: 10, background: kernel ? p.kernel : p.ground, padding: "14px 22px",
    }}>
      <div style={{ fontFamily: SANS, fontSize: L.fSmall, color: p.label }}>{label}</div>
      <div style={{ fontFamily: MONO, fontSize: L.fValue, fontWeight: 600, color: hot ? p.highlight : p.text, marginTop: 4 }}>{value}</div>
      {note ? <div style={{ fontFamily: SANS, fontSize: L.fSub, color: p.label, marginTop: 4 }}>{note}</div> : null}
    </div>;
  };

// --- scene A: ordinary Linux ------------------------------------------------
const Cap = React.createContext(true);
const Captions: React.FC<{ p: Palette; f: number; steps: Step[] }> = (props) =>
  React.useContext(Cap) ? <Caption {...props} /> : null;

const Linux: React.FC<{ p: Palette }> = ({ p }) => {
  const f = useCurrentFrame();
  const L = useL();
  const ip = f >= T(3, 10) && f < T(4, 10) ? "handler" : "compute";
  return (
    <>
      <Title p={p} text="Ordinary Linux" />
      <Box p={p} f={f} slot={0} layer="program" label="main" at={0} />
      <Box p={p} f={f} slot={1} layer="program" label="compute" sub="running" at={6} />
      <Box p={p} f={f} slot={2} layer="saved" label="saved registers" at={T(2, 10)} out={T(4, 30)} />
      <Box p={p} f={f} slot={3} layer="handler" label="on_sigint" at={T(3, 10)} out={T(4, 10)} />
      <StackLabel p={p} text="the program's stack" />
      <Panel p={p} top={L.pTopA} label="instruction pointer" value={`→ ${ip}`} hot={ip === "handler"} />
      <Terminal p={p} f={f} press={T(1, 5)} />
      <Signal p={p} f={f} from={T(1, 10)} to={T(1, 42)} tx={L.sx + L.sw - 70} ty={slotY(L, 1) + L.bh / 2} gone={T(1, 55)} />
      <Captions p={p} f={f} steps={stepsA} />
    </>
  );
};

// --- scene B: this machine ---------------------------------------------------
const Here: React.FC<{ p: Palette }> = ({ p }) => {
  const f = useCurrentFrame();
  const L = useL();
  const ksub = f < T(1, 10) ? "the system call" : f < T(2, 37) ? "waiting for input"
    : f < T(4, 10) ? "SIGINT pending" : f < T(5, 5) ? "restores the signal mask" : "returns EINTR";
  return (
    <>
      <Title p={p} text="Here: one worker, one call stack" />
      <Box p={p} f={f} slot={0} layer="program" label="main" sub={f >= T(5, 65) ? "read() returned EINTR" : undefined} at={0} />
      <Box p={p} f={f} slot={1} layer="program" label="read()" sub="C library" at={12} out={T(5, 55)} />
      <Box p={p} f={f} slot={2} layer="runtime" label="SYS_read" sub="translates the call" at={24} out={T(5, 35)} />
      <Box p={p} f={f} slot={3} layer="kernel" label="syscall" sub={ksub} at={36} out={T(5, 15)}
        dim={f >= T(1, 10) && f < T(2, 37) ? ramp(f, T(1, 10), 10) : 0} ring={f >= T(2, 37) && f < T(2, 75) ? 1 : 0} />
      <Box p={p} f={f} slot={4} layer="handler" label="on_sigint" sub="called as a function" at={T(3, 10)} out={T(4, 10)} />
      <StackLabel p={p} text="the worker's call stack" />
      <Terminal p={p} f={f} press={T(2, 5)} />
      <Signal p={p} f={f} from={T(2, 10)} to={T(2, 37)} tx={L.sx + L.sw - 70} ty={slotY(L, 3) + L.bh / 2} gone={T(2, 50)} />
      <Captions p={p} f={f} steps={stepsB} />
    </>
  );
};

// --- scene C: a loop without system calls ------------------------------------
const Loop: React.FC<{ p: Palette }> = ({ p }) => {
  const f = useCurrentFrame();
  const L = useL();
  const i = (f * 7919 * 13).toLocaleString("en-US");
  const waited = Math.max(0, (f - T(1, 35)) / 30);
  return (
    <>
      <Title p={p} text="A loop without system calls" />
      <Box p={p} f={f} slot={0} layer="program" label="main" at={0} />
      <Box p={p} f={f} slot={1} layer="program" label="loop" sub={`i = ${i}`} at={6} />
      <StackLabel p={p} text="the worker's call stack" />
      {f >= T(1, 35) ? (
        <Panel p={p} top={L.pTopC} label="kernel" value="SIGINT pending" note={`waiting ${waited.toFixed(1)} s`} kernel
          opacity={ramp(f, T(1, 35), 10)} />
      ) : null}
      <Terminal p={p} f={f} press={T(1, 5)} />
      <Signal p={p} f={f} from={T(1, 10)} to={T(1, 35)} tx={L.px + L.pw / 2} ty={L.pTopC + 20} gone={T(1, 40)} />
      <Captions p={p} f={f} steps={stepsC} />
    </>
  );
};

// theme "site" takes its colours from the blog's CSS variables, so it follows
// the reader's theme live; "light" and "dark" are fixed, for rendering.
// captions: false leaves the step text to the page, and the frame is shorter.
export const Signals: React.FC<{ theme: Theme; shape: Shape; captions?: boolean }> = ({ theme, shape, captions = true }) => {
  const [handle] = React.useState(() => (theme === "site" ? null : delayRender("fonts")));
  React.useEffect(() => { if (handle !== null) loadFonts().then(() => continueRender(handle)); }, [handle]);
  const p = palette[theme];
  return (
    <Cap.Provider value={captions}>
    <LCtx.Provider value={layouts[shape]}>
    <AbsoluteFill style={{ background: p.ground }}>
      <Sequence durationInFrames={A}><Linux p={p} /></Sequence>
      <Sequence from={A} durationInFrames={B}><Here p={p} /></Sequence>
      <Sequence from={A + B} durationInFrames={C}><Loop p={p} /></Sequence>
    </AbsoluteFill>
    </LCtx.Provider>
    </Cap.Provider>
  );
};
