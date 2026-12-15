import React from "react";
import { Composition } from "remotion";
import { Signals, SIGNALS_FRAMES, layouts } from "./Signals";

const themes = ["light", "dark"] as const;
const shapes = ["wide", "tall"] as const;

export const Root: React.FC = () => (
  <>
    {shapes.flatMap((shape) => themes.map((theme) => (
      <Composition key={`${shape}-${theme}`} id={`signals-${shape === "wide" ? "" : "tall-"}${theme}`}
        component={Signals} durationInFrames={SIGNALS_FRAMES} fps={30}
        width={layouts[shape].w} height={layouts[shape].h} defaultProps={{ theme, shape }} />
    )))}
  </>
);
