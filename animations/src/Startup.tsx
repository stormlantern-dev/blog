// Start-up: how a program gets its arguments and environment, and what PID 1
// does. Scenes as data for board().
import { Scene, board } from "./board";

const P = { name: "program", kind: "program" as const };
const R = { name: "runtime (JavaScript)", kind: "runtime" as const };
const K = { name: "kernel", kind: "kernel" as const };

const scenes: Scene[] = [
  {
    title: "Ordinary Linux",
    lanes: [P, { name: "the new stack", kind: "memory" }, K],
    items: [
      { lane: 2, slot: 0, label: "execve", sub: "writes the start-up block" },
      { lane: 1, slot: 0, label: "strings", sub: "\"cargo\", \"PATH=…\"" },
      { lane: 1, slot: 1, label: "argv, envp", sub: "pointers to the strings" },
      { lane: 1, slot: 2, label: "auxv", sub: "page size, uid, random" },
      { lane: 0, slot: 0, label: "_start", sub: "reads the stack pointer", in: 1, hot: [1, 1] },
    ],
    steps: [
      "On Linux, execve writes the arguments, the environment and a few facts onto the new stack.",
      "The program's first code finds all of it through the stack pointer.",
    ],
  },
  {
    title: "Here: the program asks for it",
    lanes: [P, R, K],
    items: [
      { lane: 2, slot: 0, label: "execve", sub: "keeps the block aside" },
      { lane: 2, slot: 1, label: "start-up block", sub: "strings, argv, envp, facts", hot: [2, 2], out: 3 },
      { lane: 0, slot: 0, label: "new instance", sub: "static data only", in: 1 },
      { lane: 0, slot: 1, label: "libc start-up", sub: "calls the runtime", in: 1, hot: [1, 1] },
      { lane: 1, slot: 0, label: "__init", in: 1, hot: [2, 3],
        sub: [[1, "first call from libc"], [2, "calls wasm_get_args"], [3, "copies the strings out"]] },
      { lane: 0, slot: 2, label: "a few pages", sub: "block copied in here", in: 2, out: 3, hot: [2, 2] },
      { lane: 1, slot: 1, label: "argv, envp", sub: "answers argc, argv, …", in: 3, hot: [3, 3] },
    ],
    steps: [
      "Here the kernel keeps the start-up block aside at exec.",
      "The new instance starts with only its static data. The C library's start-up calls the runtime.",
      "The runtime takes a few pages and calls wasm_get_args: the kernel copies the block in, its pointers rewritten for that address.",
      "The runtime copies the strings out and gives the pages back. The kernel has forgotten the block; the runtime answers from its copy.",
    ],
  },
  {
    title: "The environment as a file",
    lanes: [P, R, K],
    items: [
      { lane: 1, slot: 0, label: "nameless file", sub: "O_TMPFILE in /dev/shm" },
      { lane: 1, slot: 1, label: "NAME=value", sub: "one variable per line" },
      { lane: 2, slot: 0, label: "fd 3", sub: [[0, "the file"], [2, "closed: file gone"]], dim: [2, 2] },
      { lane: 0, slot: 0, label: "open()", sub: "/proc/self/fd/3", in: 1 },
      { lane: 2, slot: 1, label: "fd 4", sub: [[1, "the same file, read"], [2, "closed by libc"]], in: 1, dim: [2, 2] },
      { lane: 0, slot: 1, label: "environ", sub: "PATH, HOME, …", in: 1, hot: [1, 1] },
      { lane: 1, slot: 2, label: "sees close(4)", sub: "closes 3 too", in: 2, hot: [2, 2] },
    ],
    steps: [
      "The runtime makes a file without a name, open as descriptor 3 of the process, and writes NAME=value lines into it.",
      "The C library opens /proc/self/fd/3, gets descriptor 4, and reads the lines into its environment.",
      "When it closes 4, the runtime closes 3 as well, and the file disappears.",
    ],
  },
  {
    title: "PID 1",
    lanes: [{ name: "the page", kind: "runtime" }, { name: "init", kind: "program" }, K],
    items: [
      { lane: 0, slot: 0, label: "initramfs", sub: "init, lessons, crates" },
      { lane: 2, slot: 0, label: "unpack as /", sub: "then start /init" },
      { lane: 1, slot: 0, label: "/init", sub: "PID 1, built for WALI", hot: [0, 0] },
      { lane: 1, slot: 1, label: "mount", sub: "/dev /proc /sys /dev/shm", in: 1, hot: [1, 1] },
      { lane: 2, slot: 1, label: "command line", sub: "terminal size, options", in: 1 },
      { lane: 1, slot: 2, label: "mount /dev/vda", sub: "the toolchain, read-only", in: 2 },
      { lane: 0, slot: 1, label: "toolchain blocks", sub: "fetched on first read", in: 2, hot: [2, 2] },
      { lane: 1, slot: 3, label: "spawn nu", in: 3, hot: [3, 4],
        sub: [[3, "the shell you type in"], [4, "exited: start again"]] },
    ],
    steps: [
      "The page hands the kernel an initramfs. The kernel unpacks it as the root and starts /init.",
      "init mounts the system's file systems and reads the kernel command line, which the page set.",
      "It mounts the toolchain disk. The page fetches each block when the kernel first reads it.",
      "It makes the console its terminal and starts Nushell with posix_spawn, since there is no fork.",
      "When the shell exits, init starts it again: PID 1 may never end.",
    ],
  },
];

export const startup = board(scenes);
