import React from "react";
import { Composition } from "remotion";
import { Signals, SIGNALS_FRAMES, layouts } from "./Signals";

const themes = ["light", "dark"] as const;
const shapes = ["wide", "tall"] as const;

// signals-<shape>-<theme>: with the step text in the frame, for the studio.
// signals-still: the frame the blog shows before its script runs.
export const Root: React.FC = () => (
  <>
    {shapes.flatMap((shape) => themes.map((theme) => (
      <Composition key={`${shape}-${theme}`} id={`signals-${shape}-${theme}`}
        component={Signals} durationInFrames={SIGNALS_FRAMES} fps={30}
        width={layouts[shape].w} height={layouts[shape].h} defaultProps={{ theme, shape }} />
    )))}
    <Composition id="signals-still" component={Signals} durationInFrames={SIGNALS_FRAMES} fps={30}
      width={layouts.wide.w} height={layouts.wide.hBare}
      defaultProps={{ theme: "light" as const, shape: "wide" as const, captions: false }} />
  </>
);
