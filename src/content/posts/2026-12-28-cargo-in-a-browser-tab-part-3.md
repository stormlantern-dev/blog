---
title: "cargo in a browser tab, part 3: start-up, cost and source"
date: 2026-12-28
summary: "How a wasm program gets its arguments and environment from a Linux kernel in the browser, what PID 1 does, how a cargo build in a tab compares with a native one, and where the source of every part lives."
tags: [webassembly, linux, rust]
draft: false
cover: /img/posts/cargo-in-a-browser-tab-part-3/cover.png
coverAlt: "Isometric illustration on a dark navy grid. On the left, cards rise out of an open glass box. In the centre stand a dial with an orange needle and two bars, one teal and one grey, and on the right an open glass archive box holds filed folders and a coral seal."
---

[Part one](/posts/2026-12-15-cargo-in-a-browser-tab/) set up the machine: tombl's Linux kernel compiled to WebAssembly, every task a Web Worker, and programs built for WALI, an interface with one wasm import per Linux system call, modelled on x86-64. A runtime between program and kernel translates each call. [Part two](/posts/2026-12-21-cargo-in-a-browser-tab-part-2/) covered what works differently once a process is a wasm instance: its memory, its threads and its signals.

This last part covers how a program starts, what all of this costs next to a native build, and where the source of each part lives.

# Start-up

**The problem.** On Linux, `execve` builds the new program's starting state for it. The kernel copies the argument and environment strings onto the new stack, followed by arrays of pointers to them, `argv` and `envp`, and a few facts about the process: its page size, its user ID, sixteen random bytes. `_start`, the program's first code, finds all of it through the stack pointer. A wasm program has no stack the kernel could write to. Its memory is new at exec, holding only the program's own static data, and where its stack goes is the program's own decision, made when it sets the stack-pointer global described under threads. The pointers in `argv` and `envp` only mean something once it is known where in that memory the strings will sit. And a machine needs a first process, PID 1, that mounts the file systems and starts something you can type into.

**Arguments by request.** So the kernel keeps this start-up block, strings, pointer arrays and facts, aside at exec, in its record of the new process, and the program asks for it. A system call that exists only on this kernel, `wasm_get_args`, takes a buffer in the program's memory, rewrites the pointers for that buffer's address, and copies the block in. tombl's C library makes that call as it starts. The kernel hands the block over once and then forgets it; a second call fails.

WALI's C library asks differently. It imports one function for the number of arguments, one for the length of each, and one to copy each into memory it has allocated. The runtime fetches the whole block once, when the C library starts up: it takes a few pages from the page allocator, calls `wasm_get_args` into them, copies the argument and environment strings out into JavaScript, and gives the pages back. After that it answers the three imports from its copy. WALI's C library has no import for the process facts, so they stay in the kernel; Rust's standard library gets its random seeds from the `getrandom` system call instead.

**The environment as a file.** The environment takes another route, because WALI's C library was designed to read it from a file of `NAME=value` lines, whose name it asks for through one more import. A file that someone has to delete afterwards would be a poor fit, so the runtime makes one without a name. It tries a *memfd* first, a file that lives only in memory and has no path. The course's kernel is built without that system call, so in practice the runtime falls back to an `O_TMPFILE`, the same idea on an ordinary file system, in `/dev/shm` or `/tmp`. The runtime makes these system calls itself, on the process's behalf, so the file is open as descriptor N in the process's own table. It writes the environment strings from the start-up block into the file, one per line, and gives the C library the name `/proc/self/fd/N`, the path through which Linux reaches a process's own open file N. The C library opens that path, which gives it a second descriptor, reads the lines and closes it. The runtime notes the descriptor that `open` returned; when the C library closes it, the runtime closes N as well, and the file disappears. N is also marked close-on-exec, so a program the process starts never inherits it.

**PID 1.** The page gives the kernel its root file system as an *initramfs*: an archive that the kernel unpacks into memory at boot and uses as `/`. It holds a small C program built for WALI, which the kernel starts as `/init`, along with the lessons, the shell's configuration and the crates the lessons use. Everything else comes from two other places: the toolchain, Nushell included, from a disk image, and the files you write from a share that the page keeps. There is no other shell and there are no standard Unix tools. So init does by itself what a distribution's startup scripts would do:

1. It mounts `/dev`, `/proc`, `/sys`, the pseudo-terminals and a `tmpfs` on `/dev/shm`, and writes the few files programs expect, such as the host name and `/etc/passwd`.
2. It reads the kernel command line, which the page sets, for the terminal's size and the course's options.
3. It mounts the toolchain disk, read-only. The page downloads its blocks only when the kernel first reads them, in chunks of a megabyte, and keeps them in the browser's cache for the next visit. Then it mounts the share with your course files.
4. It makes the console its controlling terminal, so that Ctrl-C in the terminal reaches the shell and the program it runs.
5. It sets `PATH` and the other variables the shell needs, and starts Nushell, the shell you type into, with `posix_spawn`, since `fork` does not exist here. When the shell exits, init starts it again. PID 1 may never end: on Linux, the kernel panics when it does.

init itself runs before anything is mounted, so the runtime has nowhere to put its environment file, and init starts with an empty environment. That is why it sets every variable it needs itself.

The animation puts the two side by side, and then follows init: how a program gets its arguments on Linux and here, how the environment file comes and goes, and what PID 1 does. Step through it with the buttons.

<figure class="anim" data-anim="startup" aria-label="Animation, in steps: how a program gets its arguments and environment on Linux and here, and what init does at boot.">
  <div data-anim-host><div class="anim-stage"><img src="/img/posts/cargo-in-a-browser-tab/startup.png" width="1280" height="546" alt="Three lanes, the program, the runtime and the kernel: the runtime holds argv and envp, copied from the start-up block that the kernel handed over once." /></div></div>
  <figcaption>On Linux the start-up block is on the new stack. Here the kernel keeps it until the C library's start-up asks for it, once; the runtime then answers from its copy. The environment comes from a nameless file that disappears when the C library closes it. init mounts, starts the shell, and restarts it when it exits.</figcaption>
</figure>
<script type="module" src="/anim/loader.js"></script>

**Where it stops.**
- The environment file has one variable per line, so a value with a newline in it arrives in pieces. This is not hypothetical: cargo passes a crate's description to rustc in `CARGO_PKG_DESCRIPTION`, and descriptions often run to several lines. WALI's C library could not parse such a value, and the process ended before `main` with exit status 3. The patched C library treats a line without `=` as the continuation of the value before it, a fix of a few lines instead of a new file format on both sides. A value that continues on a line that does contain an `=` is still split, into a wrong extra variable.
- If no file can be made, the C library is told there is no environment file, and the program starts with an empty environment without any error.
- The shell comes from the toolchain disk. If the disk's device does not show up within three seconds of boot, or the shell cannot be started, init prints why on the console and waits forever; only a reload helps. A block that fails to download later, in the middle of a build, makes the page's read fail. I expect the program to see an I/O error, but I have not tried it.
- Programs that run other Unix tools find none. A crate whose build script runs `sh` or `cc` fails to build here.

# What it costs

**The problem.** Everything so far adds work that a native machine does not do. A program has to be downloaded before it can run, and handed to the browser's compiler every time it starts. Every system call goes through a translation layer and into a second wasm instance. The question is whether what is left is fast enough for a course, where someone types `cargo run` and waits.

**Downloading.** A first visit downloads three things. The kernel is a 6 MB wasm module. The initramfs, with init, the course files and the crates the lessons use, is 17 MB compressed. The toolchain is a disk image of 626 MB, of which 471 one-megabyte blocks hold data; the rest is empty and never fetched. The page stores each block gzipped, 131 MB for all of them. It fetches a block when the kernel first reads it, and after the prompt appears it fetches the rest in the background, a few at a time. Fetched blocks go into the browser's cache storage, so a second visit reads the toolchain from disk, unless the browser has evicted it to free space. Block names are hashes of their content, so a new toolchain only downloads the blocks that changed.

**Starting a program.** `rustc` is a wasm module of about 100 MB, cargo 26 MB, Nushell 41 MB. Each `execve` reads the module from the file system and gives its bytes to the browser to compile, every time: the runtime keeps no compiled modules between one start of a program and the next. A cache keyed by the file's contents would avoid that; it has not been built. A build starts rustc once for every crate, and also starts each build script it compiled, so a build pays this many times.

**Measurements.** The table puts the tab's times next to the same work done natively, on the same desktop machine: an Intel Core i9-11900KF, 8 cores with 16 threads. The tab's times come from the runtime's own benchmark script. It drives Chromium 159, headless, in a fresh browser profile for every run, with the files served from that same machine. So nothing was cached, but downloading took almost no time. Each figure is a single run, not a median. The course runs one logical CPU, so the native build is shown with one job as well as with all of them. Both sides build in the debug profile, but they are not the same compiler: the tab runs a nightly rustc from December 2026 that produces WALI wasm, natively it is the stable 1.94 that produces x86-64. The demo project is a small program that depends on `serde` and `serde_json`; with their dependencies, that is eleven crates besides the project itself. Both sides build them from source already on disk.

<sl-table density="compact" stack>
<table aria-label="Times for the same work in the browser tab and natively, in seconds">
<thead><tr><th>Work</th><th class="num">In the tab</th><th class="num">Native</th></tr></thead>
<tbody>
<tr><td data-label="Work">Open the page, to the shell prompt</td><td data-label="In the tab" class="num">1.1</td><td data-label="Native" class="num">–</td></tr>
<tr><td data-label="Work">Start rustc and print its version</td><td data-label="In the tab" class="num">0.8</td><td data-label="Native" class="num">0.01</td></tr>
<tr><td data-label="Work">Build and run the demo, from scratch, one job</td><td data-label="In the tab" class="num">33.9</td><td data-label="Native" class="num">5.2</td></tr>
<tr><td data-label="Work">The same, all 16 threads</td><td data-label="In the tab" class="num">–</td><td data-label="Native" class="num">2.3</td></tr>
<tr><td data-label="Work">Run the demo again, nothing changed</td><td data-label="In the tab" class="num">0.7</td><td data-label="Native" class="num">0.02</td></tr>
</tbody>
</table>
</sl-table>

A cold build of a project with eleven dependencies takes about half a minute, six to seven times as long as the native build with one job. Where the difference goes has not been profiled. About a dozen rustc starts at 0.8 seconds each would explain a third of it; the rest is compiled wasm being slower than native code, and the system calls. A run with nothing to rebuild still starts cargo, which reads the project and checks what changed, and that takes 0.7 seconds. An edit followed by `cargo run`, the loop a learner actually repeats, I have not timed in the tab; natively it takes 0.05 seconds.

**Where it stops.**
- The first visit downloads about 150 MB before the toolchain is complete, though the prompt appears long before that, and a slow connection makes the first build wait for blocks.
- The course runs one logical CPU, so only one of cargo's jobs runs at a time. More CPUs would let several rustc processes run at once, each in its own worker; I have not measured that.
- Every program start compiles its module again, a fixed cost of most of a second for rustc on every crate.

# Where it lives

**The problem.** The page serves a Linux kernel binary, and Linux is under the GPL: whoever passes on the binary must make the exact source it was built from available. That source is a branch in LinuxOnTab's fork, and a branch can be rewritten or deleted. The rest of the machine comes from four other places, under other licences, and anyone who wants to read or rebuild it has to find each of them.

**Five repositories.** Every part is public:

<sl-table density="compact" stack>
<table aria-label="The parts of the machine, the repository each comes from, and its licence">
<thead><tr><th>Part</th><th>Repository</th><th>Licence</th></tr></thead>
<tbody>
<tr><td data-label="Part">The kernel, unchanged, at one commit</td><td data-label="Repository"><a href="https://github.com/stormlantern-dev/linux-wasm">linux-wasm</a>, tag <code>wali-kernel-f11cdab8</code></td><td data-label="Licence">GPL-2.0 with the Linux-syscall-note</td></tr>
<tr><td data-label="Part">The runtime: tombl's JavaScript half, the translation, memory, threads, signals, and init</td><td data-label="Repository"><a href="https://github.com/stormlantern-dev/wali-runtime">wali-runtime</a></td><td data-label="Licence">MIT</td></tr>
<tr><td data-label="Part">WALI's C library, with the patches from this series</td><td data-label="Repository"><a href="https://github.com/dlouwers/wali-musl-libc/tree/course">wali-musl-libc</a>, branch <code>course</code></td><td data-label="Licence">MIT</td></tr>
<tr><td data-label="Part">The toolchain: patches and build scripts for rustc, cargo, clippy, rustfmt, rust-analyzer and Nushell</td><td data-label="Repository"><a href="https://github.com/stormlantern-dev/wali-toolchain">wali-toolchain</a></td><td data-label="Licence">MIT; Rust itself MIT or Apache-2.0</td></tr>
<tr><td data-label="Part">The course page and the lessons</td><td data-label="Repository"><a href="https://github.com/stormlantern-dev/tech-course">tech-course</a></td><td data-label="Licence">MIT</td></tr>
</tbody>
</table>
</sl-table>

The first repository is a mirror. It holds the kernel commit the course runs, so that the source stays available whatever happens to the fork. tombl's JavaScript comes from tombl's own repository, outside the kernel tree, where it is MIT too. The note in the kernel's licence says that programs which use the kernel only through system calls are not derived works of it, so the WALI programs can carry any licence. The runtime is a closer call, because it calls the kernel's exported functions directly; I treat it, like tombl's JavaScript it builds on, as the architecture's user side.

The kernel is the only GPL code the page serves. init is a small program of its own, not BusyBox, which is GPL too and would need its exact source pinned as well. The toolchain links one GPL library, cargo's libgit2, whose linking exception lets cargo be passed on under its own licence. A few crates in the toolchain and in Nushell are under the MPL, which asks only that their source be available; it is, on crates.io and in Rust's source tarball at the pinned versions. A script in the toolchain repository lists every crate's licence from the lock files.

**The source inside the binary.** A wasm module can carry custom sections: named blocks of bytes that the engine skips. After linking, the kernel's build adds one called `.wali.source`, with the source repository, the commit, the licence and the build command, the way LinuxOnTab marks its own kernel. A copy of the binary therefore says where its source is, wherever it ends up. Any tool that reads wasm sections shows it:

```sh
llvm-objcopy --dump-section=.wali.source=/dev/stdout vmlinux.wasm /dev/null
```

```
source=https://github.com/kilian-ai/linux
commit=f11cdab81c6436625f8be5e9dc0f70c7215fd04c
license=GPL-2.0 WITH Linux-syscall-note
build=make LLVM=1 linuxontab_defconfig vmlinux.wasm; Debian clang version 19.1.7 (3+b1); KBUILD_BUILD_TIMESTAMP=1970-01-01
```

The build runs in a container whose base image is pinned by its digest, from the same path, with the timestamp, user and host name that Linux puts in its version string fixed. Two builds from separate checkouts gave the same SHA-256, which is also that of the file the course serves. Compared with the kernel binary LinuxOnTab ships, only the version string differs, because its compiler and build host are named there, along with the data addresses that move when its length changes. That is the evidence that the course runs LinuxOnTab's kernel as built, unchanged.

**Where it stops.**
- The container installs its compiler from Debian's archive, so a later rebuild may get a newer package; the version in the section says which one the bytes need.
- The toolchain is not reproducible the same way. It is the Rust nightly of 11 December 2026 with the patches in its repository, but nothing checks that a rebuild gives the bytes on the disk image. Moving to a newer Rust means carrying the patches forward and rebuilding the whole toolchain.
- The C library's fixes live in a fork, not in WALI's own repository. A program built against WALI's upstream C library still runs here, but each program it starts gets a full copy of its memory, and an environment variable with a newline in it ends the program before `main`.

# What held

The kernel is Linux's own code, unchanged, and the programs come from an upstream Rust target with a small set of patches. Everything that did not fit went into the runtime between them, and most of it fit there: system calls, memory, threads, signals and start-up. What did not fit are the limits wasm itself sets. No `fork`, because a program cannot reach its own call stack. No preemption, because nothing interrupts a running worker. No memory protection, because a wasm memory has no pages to protect. Proposals for switching stacks and for finer control over memory would move some of those lines; until then, the [Rust course](/lessons/rust/) is where to see what is left, with `cargo run`.
