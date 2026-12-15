// The Signals animation as a stepper on the blog: the reader moves from step
// to step, and the current step plays on a loop. Built into
// public/anim/signals.js; loader.js imports it when the figure comes near.
import React from "react";
import { createRoot } from "react-dom/client";
import { Player, PlayerRef } from "@remotion/player";
import { Signals, SIGNALS_FRAMES, SIGNALS_STEPS, layouts, Shape } from "../src/Signals";

const TALL_BELOW = 520; // px of figure width: below this, the tall layout

const still = window.matchMedia("(prefers-reduced-motion: reduce)");

const Stepper: React.FC<{ figure: HTMLElement }> = ({ figure }) => {
  const player = React.useRef<PlayerRef>(null);
  const [step, setStep] = React.useState(0);
  const [shape, setShape] = React.useState<Shape>(() => figure.clientWidth < TALL_BELOW ? "tall" : "wide");
  // A pause by the reader sticks; motion is off until they press play.
  const [paused, setPaused] = React.useState(still.matches);
  const [visible, setVisible] = React.useState(false);

  React.useEffect(() => {
    const ro = new ResizeObserver(() => setShape(figure.clientWidth < TALL_BELOW ? "tall" : "wide"));
    ro.observe(figure);
    const io = new IntersectionObserver(([e]) => setVisible(e.isIntersecting), { threshold: 0.4 });
    io.observe(figure);
    return () => { ro.disconnect(); io.disconnect(); };
  }, [figure]);

  const { from, to, text } = SIGNALS_STEPS[step];
  // A new step (or a new layout) starts at the step's beginning; while
  // paused, it shows where the step ends up.
  React.useEffect(() => {
    const p = player.current;
    if (!p) return;
    p.seekTo(paused ? to : from);
    if (!paused && visible) p.play();
  }, [step, shape]); // eslint-disable-line react-hooks/exhaustive-deps
  // Play while in view, unless paused.
  React.useEffect(() => {
    const p = player.current;
    if (!p) return;
    if (paused || !visible) p.pause();
    else p.play();
  }, [paused, visible, shape]);

  const L = layouts[shape];
  const last = SIGNALS_STEPS.length - 1;
  return (
    <>
      <div className="anim-stage">
        <Player
          key={shape}
          ref={player}
          component={Signals}
          inputProps={{ theme: "site" as const, shape, captions: false }}
          durationInFrames={SIGNALS_FRAMES}
          fps={30}
          compositionWidth={L.w}
          compositionHeight={L.hBare}
          inFrame={from}
          outFrame={to}
          initialFrame={to}
          loop
          controls={false}
          clickToPlay={false}
          spaceKeyToPlayOrPause={false}
          acknowledgeRemotionLicense
          style={{ width: "100%", aspectRatio: `${L.w} / ${L.hBare}` }}
        />
      </div>
      <div className="anim-bar">
        <button type="button" onClick={() => setStep(Math.max(0, step - 1))} disabled={step === 0} aria-label="Previous step">
          ←<span className="anim-word"> Previous</span>
        </button>
        <span className="anim-count">Step {step + 1} of {last + 1}</span>
        <button type="button" onClick={() => setPaused(!paused)} aria-pressed={paused}>
          {paused ? "Play" : "Pause"}
        </button>
        <button type="button" onClick={() => setStep(Math.min(last, step + 1))} disabled={step === last} aria-label="Next step">
          <span className="anim-word">Next </span>→
        </button>
      </div>
      <p className="anim-step" aria-live="polite">{text}</p>
    </>
  );
};

export function mount(figure: HTMLElement) {
  const host = figure.querySelector<HTMLElement>("[data-anim-host]")!;
  host.replaceChildren();
  createRoot(host).render(<Stepper figure={figure} />);
}
