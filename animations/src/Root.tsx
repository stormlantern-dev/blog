import React from "react";
import { Composition } from "remotion";
import { Signals, SIGNALS_FRAMES, layouts } from "./Signals";
import { startup } from "./Startup";
import { threads } from "./Threads";
import { memory } from "./Memory";

const themes = ["light", "dark"] as const;
const shapes = ["wide", "tall"] as const;

const all = [
  { name: "signals", component: Signals, frames: SIGNALS_FRAMES, sizes: layouts },
  { name: "startup", component: startup.Component, frames: startup.frames, sizes: startup.sizes },
  { name: "threads", component: threads.Component, frames: threads.frames, sizes: threads.sizes },
  { name: "memory", component: memory.Component, frames: memory.frames, sizes: memory.sizes },
];

// <name>-<shape>-<theme>: with the step text in the frame, for the studio.
// <name>-still: the frame the blog shows before its script runs.
export const Root: React.FC = () => (
  <>
    {all.flatMap(({ name, component, frames, sizes: sz }) => [
      ...shapes.flatMap((shape) => themes.map((theme) => (
        <Composition key={`${name}-${shape}-${theme}`} id={`${name}-${shape}-${theme}`}
          component={component as React.FC<any>} durationInFrames={frames} fps={30}
          width={sz[shape].w} height={sz[shape].h} defaultProps={{ theme, shape }} />
      ))),
      <Composition key={`${name}-still`} id={`${name}-still`} component={component as React.FC<any>}
        durationInFrames={frames} fps={30} width={sz.wide.w} height={sz.wide.hBare}
        defaultProps={{ theme: "light", shape: "wide", captions: false }} />,
    ])}
  </>
);
