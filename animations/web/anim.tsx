// Every animation on the blog, in one bundle (public/anim/anim.js), so a page
// with several loads React and Remotion once. loader.js calls mount().
import React from "react";
import { createRoot } from "react-dom/client";
import { Stepper, StepperDef } from "./stepper";
import { Signals, SIGNALS_FRAMES, SIGNALS_STEPS, layouts as signalLayouts } from "../src/Signals";
import { startup } from "../src/Startup";
import { threads } from "../src/Threads";
import { memory } from "../src/Memory";

const defs: Record<string, StepperDef> = {
  signals: { component: Signals, frames: SIGNALS_FRAMES, steps: SIGNALS_STEPS, sizes: signalLayouts },
  startup: { component: startup.Component, frames: startup.frames, steps: startup.steps, sizes: startup.sizes },
  threads: { component: threads.Component, frames: threads.frames, steps: threads.steps, sizes: threads.sizes },
  memory: { component: memory.Component, frames: memory.frames, steps: memory.steps, sizes: memory.sizes },
};

export function mount(figure: HTMLElement) {
  const def = defs[figure.dataset.anim ?? ""];
  if (!def) throw new Error(`no animation "${figure.dataset.anim}"`);
  const host = figure.querySelector<HTMLElement>("[data-anim-host]")!;
  host.replaceChildren();
  createRoot(host).render(<Stepper figure={figure} def={def} />);
}
