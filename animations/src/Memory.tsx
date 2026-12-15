// Memory the kernel does not manage: the page allocator in the program's own
// memory, and the buffer that goes stale when another thread grows it.
import { Scene, board } from "./board";

const A = { name: "worker: thread A", kind: "program" as const };
const B = { name: "worker: thread B", kind: "program" as const };
const M = { name: "shared memory", kind: "memory" as const };

const scenes: Scene[] = [
  {
    title: "One allocator per process",
    lanes: [A, B, M],
    items: [
      { lane: 2, slot: 0, label: "data and stack", sub: "up to __heap_base" },
      { lane: 0, slot: 0, label: "mmap", sub: "first in this process", hot: [0, 0] },
      { lane: 2, slot: 1, label: "header", sub: "marker, lock", hot: [0, 1] },
      { lane: 2, slot: 2, label: "bitmap", sub: "one bit per 4 KiB page", hot: [0, 0] },
      { lane: 1, slot: 0, label: "mmap", sub: "finds the marker", in: 1, hot: [1, 1] },
      { lane: 2, slot: 3, label: "pages", in: 2, hot: [2, 4],
        sub: [[2, "first free run, or grow"], [3, "bits cleared, still readable"], [4, "zeroed, then handed out"]] },
      { lane: 0, slot: 1, label: "munmap", sub: "gives the pages back", in: 3, hot: [3, 3] },
      { lane: 1, slot: 1, label: "mmap", sub: "gets the same pages", in: 4, hot: [4, 4] },
    ],
    steps: [
      "The first mmap in a process writes a marker and a bitmap into the program's own memory, after __heap_base.",
      "Another thread finds the marker and uses the same bitmap, under a lock. One allocator, however many workers.",
      "An allocation takes the first run of free pages that is long enough, and grows the memory when there is none.",
      "munmap clears the bits. The pages stay readable, because a wasm memory has no holes, and it never shrinks.",
      "A reused page still holds its old contents, so the runtime clears it before handing it out again.",
    ],
  },
  {
    title: "A buffer that is too short",
    lanes: [A, B, M],
    items: [
      { lane: 2, slot: 0, label: "memory", sub: [[0, "64 MiB"], [1, "80 MiB"]], hot: [1, 1] },
      { lane: 0, slot: 0, label: "buffer", sub: [[0, "64 MiB long"], [1, "80 MiB long"]] },
      { lane: 1, slot: 0, label: "buffer", sub: [[0, "64 MiB long"], [4, "80 MiB long"]], warn: [2, 3], hot: [4, 4] },
      { lane: 0, slot: 1, label: "memory.grow", sub: "16 MiB more", in: 1, hot: [1, 1] },
      { lane: 1, slot: 1, label: "write", in: 2, warn: [2, 2], hot: [4, 4],
        sub: [[2, "at 70 MiB: lost"], [3, "at 70 MiB: checked first"], [4, "at 70 MiB: lands"]] },
      { lane: 1, slot: 2, label: "grow(0)", sub: "grows nothing", in: 3, hot: [3, 3] },
    ],
    steps: [
      "JavaScript sees a wasm memory through a buffer object, whose length is fixed when the buffer is made.",
      "Thread A's mmap grows the memory, and A gets a new buffer of the new length.",
      "Thread B can still be handed its old, shorter buffer. A write past its end does nothing, and nothing reports it.",
      "So before it touches an address past its buffer's end, the runtime calls grow(0), which grows nothing.",
      "The engine replaces the buffer with one of the current length, and the write lands.",
    ],
  },
];

export const memory = board(scenes);
