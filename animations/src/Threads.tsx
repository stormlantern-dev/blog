// Threads, clone and no fork. Scenes as data for board().
import { Scene, board } from "./board";

const mem = { name: "shared memory", kind: "memory" as const };

const scenes: Scene[] = [
  {
    title: "A thread: same memory, own globals",
    lanes: [{ name: "worker: main thread", kind: "program" }, { name: "worker: new thread", kind: "program" }, mem],
    items: [
      { lane: 0, slot: 0, label: "instance 1", sub: "running main" },
      { lane: 0, slot: 1, label: "__stack_pointer", sub: "→ main's stack" },
      { lane: 2, slot: 0, label: "program data" },
      { lane: 2, slot: 1, label: "main's stack", warn: [2, 2] },
      { lane: 2, slot: 2, label: "thread's stack", sub: "allocated by pthread_create", hot: [3, 3] },
      { lane: 1, slot: 0, label: "instance 2", sub: "same module, same memory", in: 1, hot: [1, 1] },
      { lane: 1, slot: 1, label: "__stack_pointer", in: 2, warn: [2, 2], hot: [3, 3],
        sub: [[2, "→ main's stack!"], [3, "→ thread's stack"]] },
    ],
    steps: [
      "pthread_create allocates a stack for the thread. The runtime turns its call into a clone that shares the memory.",
      "The page starts a worker for the new task. It instantiates the same module over the same memory.",
      "Its stack pointer is a global of the new instance, reset to the linker's value: the main thread's stack.",
      "The thread's start function sets the stack pointer and thread-local storage from its argument first. Now both run.",
    ],
  },
  {
    title: "Starting a program: posix_spawn",
    lanes: [{ name: "worker: cargo", kind: "program" }, { name: "worker: child", kind: "program" }, { name: "memory", kind: "memory" }],
    items: [
      { lane: 0, slot: 0, label: "cargo", sub: [[0, "waits (vfork)"], [3, "runs again"]], dim: [0, 2], hot: [3, 3] },
      { lane: 2, slot: 0, label: "cargo's memory", sub: "lent to the child" },
      { lane: 1, slot: 0, label: "child", sub: "cargo's memory, own stack", in: 1, out: 2, hot: [1, 1] },
      { lane: 2, slot: 1, label: "child's stack", sub: "set by the patched libc", in: 1, out: 2 },
      { lane: 1, slot: 0, label: "rustc", sub: "after execve", in: 2, hot: [2, 2] },
      { lane: 2, slot: 1, label: "rustc's memory", sub: "new, its own", in: 2, hot: [2, 2] },
    ],
    steps: [
      "cargo calls posix_spawn: a clone with CLONE_VM and CLONE_VFORK. cargo waits.",
      "The child borrows cargo's memory. The patched C library gives it a stack of its own first.",
      "The child calls execve for rustc: a new instance, with a memory of its own.",
      "cargo runs again. Without the patch, the child would have had a full copy of cargo's memory.",
    ],
  },
  {
    title: "No fork",
    lanes: [{ name: "worker: parent", kind: "program" }, { name: "worker: child?", kind: "program" }, { name: "memory", kind: "memory" }],
    items: [
      { lane: 0, slot: 0, label: "fork()", sub: [[0, "deep inside the program"], [2, "returns ENOSYS"]], hot: [2, 2] },
      { lane: 0, slot: 1, label: "engine's stack", kind: "engine", sub: "return addresses, locals", hot: [1, 1] },
      { lane: 2, slot: 0, label: "program memory", sub: "could be copied" },
      { lane: 1, slot: 0, label: "new instance", sub: "starts at a function", in: 2 },
      { lane: 1, slot: 1, label: "engine's stack", kind: "engine", sub: "empty", in: 2, warn: [2, 2] },
    ],
    steps: [
      "fork has to return twice: in the child too, from inside the same call, deep in the program.",
      "Those frames live on the engine's stack, outside the memory the program can read or copy.",
      "A new instance can only start at the beginning of a function, so the runtime returns ENOSYS.",
    ],
  },
];

export const threads = board(scenes);
