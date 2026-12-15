import React from "react";
import { Composition } from "remotion";
import { Signals, SIGNALS_FRAMES } from "./Signals";

export const Root: React.FC = () => (
  <>
    <Composition id="signals-light" component={Signals} durationInFrames={SIGNALS_FRAMES}
      fps={30} width={1280} height={720} defaultProps={{ theme: "light" as const }} />
    <Composition id="signals-dark" component={Signals} durationInFrames={SIGNALS_FRAMES}
      fps={30} width={1280} height={720} defaultProps={{ theme: "dark" as const }} />
  </>
);
