---
title: "cargo in a browser tab: how a Linux program becomes a wasm process"
date: 2026-12-21
summary: "The Rust course on this blog runs rustc, cargo and clippy in a browser tab, on a Linux kernel compiled to WebAssembly. This is the runtime in between: what each part of it solves, how, and where it stops."
tags: [webassembly, linux, rust]
draft: false
---

<!--
DRAFT. Prose rules while writing:
- Reader: a backend engineer who knows syscalls, processes and mmap, and roughly what
  WebAssembly is. Does not know WALI, linux-wasm, or how browsers do threads.
- Every section opens with the problem it solves, then how, then where it stops.
- No issue numbers or internal file names; name things by their role.
- Code only where it shows the mechanism, trimmed.
- For every mechanism: what happens when it fails.
-->

The [Rust course](/lessons/rust/) on this blog has a terminal. Type `cargo run` and a real `rustc` compiles your code, links it and runs it; `cargo test`, `cargo clippy` and `rustfmt` work the same way. No server does any of that. It all happens in the tab.

It is not an emulator. JSLinux and v86 emulate an x86 processor in JavaScript and boot an ordinary Linux on it, so every guest instruction is interpreted or translated at run time. Here the kernel and the programs are both WebAssembly, compiled to machine code by the browser's own wasm compiler. What makes that work is about fourteen hundred lines of TypeScript between two projects that were never meant for each other. This post is about that piece, which I called wali-runtime: what each part of it solves, how, and where it stops.

I assume you know what a system call, a process and `mmap` are, and roughly what WebAssembly is: a portable bytecode whose program sees one flat array of bytes as its memory, which browsers compile to machine code. Nothing more.

# Two halves that do not fit

**The problem.** The Rust compiler and cargo are ordinary Linux programs. cargo starts `rustc` as a child process and waits for it; `rustc` starts the linker. They talk through pipes, use threads, ask the terminal for its size and expect Ctrl-C to stop them. Running them in a browser needs two things: something that provides all of that, and a way to compile the programs for it.

Two existing projects each solve one half.

**The kernel: linux-wasm.** tombl's [Linux WebAssembly port](https://github.com/tombl/linux) treats wasm as one more processor architecture, next to arm64 and riscv. The scheduler, the file systems, pipes, signals and the page cache are the real Linux code, compiled to a wasm module; kernel threads [run as JavaScript workers](https://github.com/tombl/linux), and programs start through binfmt, the kernel's mechanism for choosing how to load an executable. I use a fork of it at Linux 7.1, built unchanged. Programs for this kernel are normally built against tombl's own port of musl, the C library, and speak the kernel's native system-call interface: the generic 32-bit one that newer Linux architectures share.

**The programs: WALI.** The [WebAssembly Linux Interface](https://github.com/arjunr2/WALI) is a research project ([paper](https://dl.acm.org/doi/10.1145/3689031.3717470)). It is deliberately thin: a wasm module imports one function per Linux system call, named after the x86-64 call (`SYS_openat`, `SYS_clone`, `SYS_rt_sigaction`), and calls it the way C code calls the kernel. Rust has a target for it, [`wasm32-wali-linux-musl`](https://doc.rust-lang.org/rustc/platform-support/wasm32-wali-linux.html), tier 3, with a musl port of its own. That target is what makes cargo and rustc compilable for wasm at all; the toolchain in the course is the Rust nightly source with a set of patches on top. WALI's own engine is a standalone runtime that passes each call on to the Linux it runs on. It is not a browser, and it is not a kernel.

**Why not WASI.** WASI is the better-known system interface for wasm, but it is built around handing a module only the files and sockets it was given, and it has no processes: no fork, no exec, no signals. Threads are an [early-stage proposal](https://github.com/WebAssembly/WASI/blob/main/docs/Proposals.md). cargo cannot do its job without starting rustc.

**The gap.** A WALI program expects a host that behaves like 64-bit x86 Linux. The wasm kernel speaks its own 32-bit interface and expects programs built against its own C library. wali-runtime sits in between: it runs WALI modules as ordinary processes of the wasm kernel, and translates every call they make. The toolchain stays on an upstream Rust target, and the kernel stays unmodified. Everything that does not fit is in the runtime, and the rest of this post is about what that turned out to be.
