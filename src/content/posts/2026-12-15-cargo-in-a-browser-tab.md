---
title: "cargo in a browser tab, part 1: a Linux program as a wasm process"
date: 2026-12-15
summary: "The Rust course on this blog runs rustc and cargo in a browser tab, on Linux compiled to WebAssembly. Part one: the two projects it joins, the machine they run on, and how a Linux program becomes a wasm process whose system calls are translated."
tags: [webassembly, linux, rust]
draft: false
cover: /img/posts/cargo-in-a-browser-tab/cover.png
coverAlt: "Isometric illustration on a dark navy grid. On the left, an empty browser window stands upright. In the centre, a glowing teal hexagonal chip sits in a glass enclosure, and on the right three grey cubes are wired to it, each trace passing through a small orange glass prism."
---


The [Rust course](/lessons/rust/) on this blog has a terminal. Type `cargo run` and a real `rustc` compiles your code, links it and runs it; `cargo test`, `cargo clippy` and `rustfmt` work the same way. No server does any of that. It all happens in the tab.

It is not an emulator. JSLinux and v86 emulate an x86 processor in JavaScript and boot an ordinary Linux on it, so every guest instruction is interpreted or translated at run time. Here the kernel and the programs are both WebAssembly, compiled to machine code by the browser's own wasm compiler when they start, instead of being interpreted instruction by instruction. That is what makes a compiler as large as rustc usable in a tab. What makes it work is about fourteen hundred lines of TypeScript between two projects that were never meant for each other. This series, in three parts, is about that piece, the runtime in between: what each part of it solves, how, and where it stops. Along the way it shows how far WebAssembly can be bent into Linux processes, threads and memory mappings, and where it breaks.

I assume you know what a system call, a process and `mmap` are, and roughly what WebAssembly is: a portable bytecode whose program sees one flat array of bytes as its memory, which browsers compile to machine code. Nothing more.

# Two halves that do not fit

**The problem.** The Rust compiler and cargo are ordinary Linux programs. cargo starts `rustc` as a child process and waits for it; `rustc` starts the linker. They talk through pipes, use threads, ask the terminal for its size and expect Ctrl-C to stop them. Running them in a browser needs two things: something that provides all of that, and a way to compile the programs for it.

Two existing projects each solve one half.

**The kernel: linux-wasm.** tombl's [Linux WebAssembly port](https://github.com/tombl/linux) treats wasm as one more processor architecture, next to arm64 and riscv. The scheduler, the file systems, pipes, signals and the page cache are the real Linux code, compiled to a wasm module; kernel threads run as JavaScript workers, and programs start through binfmt, the kernel's mechanism for choosing how to load an executable. I use the fork that [LinuxOnTab](https://github.com/kilian-ai/linuxontab), another project that runs Linux in a tab, keeps of it at Linux 7.1, its C code built unchanged. Programs for this kernel are normally built against tombl's own port of musl. musl is a C library, and the C library is the layer that actually issues the system calls, so every system-call interface needs its own port of it. tombl's speaks the kernel's native interface: the generic 32-bit one that newer Linux architectures share, with its own call numbers and structure layouts.

**The programs: WALI.** The [WebAssembly Linux Interface](https://github.com/arjunr2/WALI) is a research project ([paper](https://dl.acm.org/doi/10.1145/3689031.3717470)). It is deliberately thin: a wasm module imports one function per Linux system call, named after the x86-64 call (`SYS_openat`, `SYS_clone`, `SYS_rt_sigaction`), and calls it the way C code calls the kernel. Numbers and structure layouts follow x86-64, but pointers stay 32 bits wide; a later section shows what that means. Rust has a target for it, [`wasm32-wali-linux-musl`](https://doc.rust-lang.org/rustc/platform-support/wasm32-wali-linux.html), tier 3, which means the Rust project publishes no builds of it and you build the toolchain yourself. It has a musl port of its own. That target is what makes cargo and rustc compilable for wasm at all; the toolchain in the course is the Rust nightly source with a set of patches on top. WALI's reference engine is a standalone program that passes each call on to the Linux it runs on, so it needs a real Linux underneath.

**Why not WASI.** WASI is the better-known system interface for wasm, but it is built around handing a module only the files and sockets it was given, and it has no processes: no fork, no exec, no signals. Threads are an [early-stage proposal](https://github.com/WebAssembly/WASI/blob/main/docs/Proposals.md). cargo cannot do its job without starting rustc.

**The gap.** A WALI program expects a host that behaves like 64-bit x86 Linux. The wasm kernel speaks its own 32-bit interface and expects programs built against its own C library. The runtime sits in between: it runs WALI modules as ordinary processes of the wasm kernel, and translates every call they make. The toolchain stays on an upstream Rust target, with small patches to Rust's sources, a dozen crates and WALI's C library, and the kernel stays unmodified. Everything that does not fit is in the runtime, and the rest of this series is about what that turned out to be.

# The machine

**The problem.** Linux assumes processors that run at the same time, share memory, and can stop and wait: a task that has nothing to do sleeps until something wakes it. JavaScript in a page has none of that. The page runs on one thread, its event loop, which must never block. Web Workers add threads, but each one has its own memory and talks to the others only through messages.

The JavaScript half of tombl's project bridges this, and the runtime builds on it unchanged, apart from a few small hooks in that JavaScript that come up later in the series. The kernel's own code has none.

**One kernel, many workers.** First, two wasm words. A *module* is compiled code; an *instance* is that code made runnable, with its own global variables and with the memory it was given, roughly as an object is to its class. The kernel is one wasm module, and its memory is one *shared* wasm memory: a `SharedArrayBuffer`, the browser's kind of memory that several workers can see at once. Every kernel task (Linux's word for anything it schedules: a process, a thread, a kernel thread) gets a Web Worker of its own. That worker instantiates the same kernel module over that same memory, so all of them run one kernel, and the kernel's data structures are the same bytes for each.

A task does not run whenever its worker likes. The kernel is configured with a number of logical CPUs, and a CPU is a token. When the scheduler switches from task A to task B, A's worker hands its CPU to B by writing that CPU's number into a field of B's task record in shared memory, and waking B's worker. Then A's worker blocks on its own state word until it gets a CPU back:

```c
/* the kernel's context switch, trimmed */
atomic_cmpxchg(&to_info->running_cpu, other_cpu, cpu);      /* give B the CPU */
__builtin_wasm_memory_atomic_notify(&to_info->running_cpu.counter, 1);
for (;;) {                                                  /* A sleeps */
	if (atomic_read(&from_info->running_cpu) >= 0) break;
	__builtin_wasm_memory_atomic_wait32(&from_info->running_cpu.counter,
					    WASM_CPU_PARKED, -1);
}
```

Those two builtins are WebAssembly's own atomic wait and notify, the same operation JavaScript has as `Atomics.wait`. A worker may block on them; the page's main thread may not. So the main thread only starts the kernel, creates a worker whenever the kernel needs one for a new task, and raises the interrupts for the devices described below. Every task runs in a worker. The course machine has one logical CPU, so one task runs at a time, the way a single-core machine works.

One thing a real CPU has is missing: a timer interrupt that stops a running task. A worker running wasm code cannot be interrupted from outside, so the kernel takes back the CPU only when the task enters it, with a system call. The kernel checks its timers on that path too. Scheduling is therefore cooperative. A task that computes without making system calls keeps the only CPU until it does, and everything else, the shell included, waits.

**The devices are in the page.** The kernel's disks, console and random-number source are virtio devices, the standard interface that virtual machines use for their hardware. Here the other side of each device is JavaScript in the page: the console is the terminal you type in, a block device holds the toolchain, a file-system share holds the course files, and the entropy device reads from the browser's random-number generator.

The diagram shows how the parts fit together.

<figure class="d2-diagram" role="img" aria-label="The page holds the terminal and the virtio devices, connected to the shared kernel memory. Two Web Workers, for cargo and for rustc, each hold the kernel and the program; both kernel instances use the one kernel memory, and each program has a memory of its own, as the next section explains.">
  <img src="/img/diagrams/cargo-in-a-browser-tab-machine.svg" alt="" />
  <figcaption>Every worker runs the same kernel over the same kernel memory. A worker for a kernel thread holds only the kernel; one for a process also holds the program, with that process's own memory beside it.</figcaption>
</figure>

**Where it stops: cross-origin isolation.** Browsers give a page `SharedArrayBuffer` only when it is *cross-origin isolated*: its server sends two headers, `Cross-Origin-Opener-Policy: same-origin` and `Cross-Origin-Embedder-Policy: require-corp`, which promise that nothing from another site is loaded into the page without consent. This is a defence against Spectre-style timing attacks, which shared memory makes easier: a worker that does nothing but increment a counter in shared memory is a precise clock for another ([MDN](https://developer.mozilla.org/en-US/docs/Web/JavaScript/Reference/Global_Objects/SharedArrayBuffer#security_requirements)). This blog is static files on GitHub Pages, which cannot set custom headers (it is an [open request](https://github.com/orgs/community/discussions/13309) since 2022), and a `<meta http-equiv>` tag cannot set these two either. So the course page registers a service worker, the browser's programmable proxy for a site, which adds the two headers to every response it serves. The page that registered it was not served by it, so the page reloads once, and the second load comes through the service worker with the headers. If the browser does not run the service worker, the page has no shared memory and the machine cannot start. There is no fallback that would run a kernel without one.

# A process is a wasm instance

**The problem.** On a normal machine a process is an address space: the kernel gives it page tables, and switching processes switches page tables. WebAssembly has nothing like that. A wasm module sees one linear memory, and a pointer is just an index into it. A program cannot reach any memory outside its own, and the kernel cannot reach into the program's memory with an ordinary pointer either. A running module cannot replace its own code, so `execve`, which swaps the program inside a process for another one, has no direct counterpart.

**One instance, one memory.** In tombl's design a process is a wasm *instance*: the program module, instantiated with a memory of its own. That memory is a separate wasm memory, not part of the kernel's, and shared, so that the process's threads can use it too; part two comes back to that. The program runs in the same worker as its kernel task, and its imports point straight at that worker's kernel instance. A system call is therefore a plain function call from one wasm instance into another, on the same thread. No message is posted and nothing is serialised. If the call has to wait, for input from the terminal say, the kernel parks the worker the way the previous section showed, and the program's call simply has not returned yet.

When the kernel needs the program's bytes, for the buffer of a `write` or the path of an `open`, it cannot dereference the pointer. Linux already routes every such access through a few functions, `copy_from_user` and `copy_to_user`, because user pointers cannot be trusted on any architecture. On wasm those become imports: JavaScript in the worker copies the bytes between the program's memory and the kernel's.

The diagram follows one `read` from the terminal, with the runtime's translation in the middle (more on that in the next section).

<figure class="d2-diagram" role="img" aria-label="Sequence, all in one worker except the console: 1, the program calls the runtime's SYS_read; 2, the runtime calls the kernel's syscall entry; 3, the kernel finds no input and parks the worker; 4, the console in the page delivers a key press and the kernel wakes; 5, it copies the byte into the program's memory; 6 and 7, the count returns to the runtime and then to the program.">
  <img src="/img/diagrams/cargo-in-a-browser-tab-syscall.svg" alt="" />
  <figcaption>A read is a chain of ordinary calls on one worker. The only wait is inside the kernel, in step 3, and in step 5 the byte reaches the program's memory as a copy that JavaScript in the worker makes.</figcaption>
</figure>

**execve by exception.** Starting a new program goes through binfmt as usual. The kernel reads the executable from the file system and hands its bytes to the worker. The worker compiles them with `WebAssembly.Module`, checks the module, and allocates a fresh memory. Until this point the old program is untouched, so anything that fails here returns to it as an ordinary error from `execve`. Then the kernel commits to the exec, the point after which there is no way back, and the worker creates the new instance. What is left is the old program, which is still on the JavaScript call stack, in the middle of its `execve` call. The worker's system-call wrapper notices that the instance changed under it and throws:

```ts
const syscall = (nr, a0, a1, a2, a3, a4, a5) => {
  const original = instance;
  const ret = kernel.exports.syscall(nr, a0, a1, a2, a3, a4, a5);
  if (instance !== original) {    // this call was a successful execve
    call_entry = call_start;      // next time round: the new _start
    throw HALT_USER;
  }
  return ret;
};
```

`HALT_USER` is only a marker value. A JavaScript exception passes through wasm frames as through JavaScript ones, so the throw unwinds the old program's frames. The worker runs the program from a loop that calls `call_entry`; it catches the marker and goes round again, now into `_start`, the new program's entry point. The old instance and its memory are left to the garbage collector.

**Where the runtime comes in.** Before the worker instantiates anything, it checks the module's imports. A wasm module lists everything it needs from outside, each under a module name and a field name, and those imports are not only functions: a program for this kernel imports its memory too, which the worker creates and passes in. The module must import exactly one memory, shared, with a maximum size, and every other import must be one the worker can supply. tombl's worker supplies the imports of its own C library. The runtime adds a hook here: a module that imports under the module name `wali` gets the runtime's imports instead, and the check accepts exactly the WALI calls the runtime implements. Programs for both interfaces can run side by side on one kernel.

**Where it stops.** A module that fails the check is refused before it runs. `execve` returns `ENOEXEC`, "exec format error". Every import has to be resolved when the instance is created, so the check covers every system call the program could make, including ones it never makes in practice. A program that would call an unimplemented system call therefore fails at start-up, with an error that names the problem, instead of crashing halfway through a build.

# Translating system calls

**The problem.** A WALI program and the wasm kernel both speak Linux, but not the same Linux. WALI takes its system calls from x86-64: their names, their argument conventions, and the layouts of the structures they pass, with one twist: pointers and sizes stay 32 bits wide, while `long` is 64 bits ([Rust's target notes](https://doc.rust-lang.org/rustc/platform-support/wasm32-wali-linux.html)). The kernel is a 32-bit Linux of the generic kind that newer architectures use. It has no `open` or `stat`, only their newer forms. It numbers its calls differently, takes 64-bit values as two 32-bit halves, and lays out several structures differently. Pass a WALI call through unchanged, and the kernel either refuses it or, worse, accepts it and reads the wrong bytes.

**One function per call.** The runtime supplies every `wali` import as a small JavaScript function, about 170 system calls in all. Each one rewrites the call into the kernel's terms and calls the kernel's system-call entry, `kernel.exports.syscall`, which the previous section showed. Most are one line. The table lists the kinds of rewriting, with an example of each.

<sl-table density="compact" stack>
<table aria-label="Kinds of system-call translation, with an example of each">
<thead><tr><th>Kind</th><th>The program calls</th><th>The kernel gets</th></tr></thead>
<tbody>
<tr><td data-label="Kind">Number</td><td data-label="The program calls"><code>SYS_read</code></td><td data-label="The kernel gets"><code>read (63, not 0)</code></td></tr>
<tr><td data-label="Kind">Older call</td><td data-label="The program calls"><code>SYS_open(path, f, m)</code></td><td data-label="The kernel gets"><code>openat(AT_FDCWD, path, f, m)</code></td></tr>
<tr><td data-label="Kind">64-bit argument</td><td data-label="The program calls"><code>SYS_pread64(fd, b, n, off)</code></td><td data-label="The kernel gets"><code>pread64(fd, b, n, lo, hi)</code></td></tr>
<tr><td data-label="Kind">Time</td><td data-label="The program calls"><code>SYS_poll(fds, n, ms)</code></td><td data-label="The kernel gets"><code>ppoll_time64(fds, n, &ts, …)</code></td></tr>
<tr><td data-label="Kind">Structure</td><td data-label="The program calls"><code>SYS_stat(path, buf)</code></td><td data-label="The kernel gets"><code>statx, then rewrite</code></td></tr>
<tr><td data-label="Kind">Constant</td><td data-label="The program calls"><code>SO_RCVTIMEO</code></td><td data-label="The kernel gets"><code>SO_RCVTIMEO_NEW</code></td></tr>
</tbody>
</table>
</sl-table>

The rows need a word each. `open` becomes `openat` with `AT_FDCWD`, "relative to the current directory", and the runtime adds the flag that 32-bit Linux needs for files over 2 GiB. `pread64` gets its offset as two 32-bit halves. The suffixes `_time64` and `_NEW` mark variants that 32-bit Linux added so that times do not overflow in 2038; the kernel accepts only those, so `poll`'s milliseconds become a 64-bit `timespec` (seconds and nanoseconds). `stat` becomes `statx`, the newer stat whose answer has the same layout on every architecture, and that answer is rewritten into x86-64's 144-byte `struct stat`.

Three of them, from the runtime and trimmed, show the pattern. `K` is the kernel's entry, `lo` and `hi` split a 64-bit value, and `R` turns the kernel's 32-bit result, a count or a negative error code, into the JavaScript `BigInt` that a 64-bit wasm return value has to be:

```ts
SYS_read:    (fd, buf, n) => R(K(NR.read, fd, buf, n)),
SYS_pread64: (fd, buf, n, off) => R(K(NR.pread64, fd, buf, n, lo(off), hi(off))),
SYS_open:    (path, flags, mode) => sys.SYS_openat(AT_FDCWD, path, flags, mode),
```

A few calls need more than a rename. `dup2(fd, fd)` must succeed when the descriptor is open, but its replacement `dup3` refuses equal descriptors, so that case becomes a check with `fcntl`. The details a signal handler can ask for about its signal sit at different offsets in the kernel's layout and in WALI's, so such a handler gets a converted copy. And wasm hands 32-bit integers to JavaScript as signed numbers, so the runtime treats every pointer as unsigned, or an address above 2 GiB would come out negative.

**Scratch space in the program's memory.** Some rewrites need a structure the program never passed: the `timespec` that `ppoll` wants instead of `poll`'s milliseconds, or the `statx` buffer that becomes a `struct stat`. The kernel copies such structures from user addresses, so they must live in the program's memory, not in JavaScript. Each thread therefore gets 64 KiB of scratch space in its own process's memory, used as a stack: a call takes what it needs and gives it back on return. A stack because a signal handler can run while a system call is in progress. The kernel delivers signals on its way out of a system call, and it calls the handler from there, before that call has returned to the program: the handler's frames sit on top of the call's, on the same thread. The handler can make system calls of its own, and their scratch then sits on top of the interrupted call's, and is gone before that call continues. The scratch block comes from the page allocator that part two describes, the first time a thread needs it. Running out of it, which would take signal handlers nested very deep, makes the runtime throw an error rather than write past it.

```ts
// scoped() gives the scratch back when the call returns
SYS_poll: (fds, nfds, ms) => scoped(() => {
  let ts = 0;  // no timespec: wait forever
  if (ms >= 0) {
    ts = salloc(16);  // a timespec in the scratch space
    st64(ts, Math.floor(ms / 1000));  // store 64 bits: seconds
    st64(ts + 8, (ms % 1000) * 1e6);  // then nanoseconds
  }
  return R(K(NR.ppoll_time64, fds, nfds, ts, 0, 8));  // no signal mask
}),
```

**Where it stops.** A translation error does not crash. The call succeeds and hands the program a plausible wrong answer: a file size in the place of its inode number, a time in the wrong unit. That is the risk in this whole layer, and nothing checks it automatically. The layouts come from the WALI specification, its C library and the kernel's own headers. What tests them is the toolchain: building a project with cargo exercises most of these calls, and a stress test runs threads, large allocations, file I/O and pipes in the guest. A call that neither of them uses could still be wrong.

# Next

Part two, on 21 December, is about three things that work differently once a process is a wasm instance: its memory, its threads and its signals. Part three, on 28 December, covers how a program starts, what all of this costs next to a native build, and where each part of it lives.
