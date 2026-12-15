---
title: "cargo in a browser tab: how a Linux program becomes a wasm process"
date: 2026-12-21
summary: "The Rust course on this blog runs rustc, cargo and clippy in a browser tab, on a Linux kernel compiled to WebAssembly. This is the runtime between that kernel and programs built for a Linux-like wasm target: what each part of it solves, how, and where it stops."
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

It is not an emulator. JSLinux and v86 emulate an x86 processor in JavaScript and boot an ordinary Linux on it, so every guest instruction is interpreted or translated at run time. Here the kernel and the programs are both WebAssembly, compiled to machine code by the browser's own wasm compiler when they start, instead of being interpreted instruction by instruction. That is what makes a compiler as large as rustc usable in a tab. What makes it work is about fourteen hundred lines of TypeScript between two projects that were never meant for each other. This post is about that piece, the runtime in between: what each part of it solves, how, and where it stops. Along the way it shows how far WebAssembly can be bent into Linux processes, threads and memory mappings, and where it breaks.

I assume you know what a system call, a process and `mmap` are, and roughly what WebAssembly is: a portable bytecode whose program sees one flat array of bytes as its memory, which browsers compile to machine code. Nothing more.

# Two halves that do not fit

**The problem.** The Rust compiler and cargo are ordinary Linux programs. cargo starts `rustc` as a child process and waits for it; `rustc` starts the linker. They talk through pipes, use threads, ask the terminal for its size and expect Ctrl-C to stop them. Running them in a browser needs two things: something that provides all of that, and a way to compile the programs for it.

Two existing projects each solve one half.

**The kernel: linux-wasm.** tombl's [Linux WebAssembly port](https://github.com/tombl/linux) treats wasm as one more processor architecture, next to arm64 and riscv. The scheduler, the file systems, pipes, signals and the page cache are the real Linux code, compiled to a wasm module; kernel threads run as JavaScript workers, and programs start through binfmt, the kernel's mechanism for choosing how to load an executable. I use the fork that [LinuxOnTab](https://github.com/kilian-ai/linuxontab), another project that runs Linux in a tab, keeps of it at Linux 7.1, its C code built unchanged. Programs for this kernel are normally built against tombl's own port of musl. musl is a C library, and the C library is the layer that actually issues the system calls, so every system-call interface needs its own port of it. tombl's speaks the kernel's native interface: the generic 32-bit one that newer Linux architectures share, with its own call numbers and structure layouts.

**The programs: WALI.** The [WebAssembly Linux Interface](https://github.com/arjunr2/WALI) is a research project ([paper](https://dl.acm.org/doi/10.1145/3689031.3717470)). It is deliberately thin: a wasm module imports one function per Linux system call, named after the x86-64 call (`SYS_openat`, `SYS_clone`, `SYS_rt_sigaction`), and calls it the way C code calls the kernel. Numbers and structure layouts follow x86-64, but pointers stay 32 bits wide; a later section shows what that means. Rust has a target for it, [`wasm32-wali-linux-musl`](https://doc.rust-lang.org/rustc/platform-support/wasm32-wali-linux.html), tier 3, which means the Rust project publishes no builds of it and you build the toolchain yourself. It has a musl port of its own. That target is what makes cargo and rustc compilable for wasm at all; the toolchain in the course is the Rust nightly source with a set of patches on top. WALI's reference engine is a standalone program that passes each call on to the Linux it runs on, so it needs a real Linux underneath.

**Why not WASI.** WASI is the better-known system interface for wasm, but it is built around handing a module only the files and sockets it was given, and it has no processes: no fork, no exec, no signals. Threads are an [early-stage proposal](https://github.com/WebAssembly/WASI/blob/main/docs/Proposals.md). cargo cannot do its job without starting rustc.

**The gap.** A WALI program expects a host that behaves like 64-bit x86 Linux. The wasm kernel speaks its own 32-bit interface and expects programs built against its own C library. The runtime sits in between: it runs WALI modules as ordinary processes of the wasm kernel, and translates every call they make. The toolchain stays on an upstream Rust target, with small patches to Rust's sources, a dozen crates and WALI's C library, and the kernel stays unmodified. Everything that does not fit is in the runtime, and the rest of this post is about what that turned out to be.

# The machine

**The problem.** Linux assumes processors that run at the same time, share memory, and can stop and wait: a task that has nothing to do sleeps until something wakes it. JavaScript in a page has none of that. The page runs on one thread, its event loop, which must never block. Web Workers add threads, but each one has its own memory and talks to the others only through messages.

The JavaScript half of tombl's project bridges this, and the runtime builds on it unchanged, apart from a few small hooks in that JavaScript that come up later. The kernel's own code has none.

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

**One instance, one memory.** In tombl's design a process is a wasm *instance*: the program module, instantiated with a memory of its own. That memory is a separate wasm memory, not part of the kernel's, and shared, so that the process's threads can use it too; the section on threads comes back to that. The program runs in the same worker as its kernel task, and its imports point straight at that worker's kernel instance. A system call is therefore a plain function call from one wasm instance into another, on the same thread. No message is posted and nothing is serialised. If the call has to wait, for input from the terminal say, the kernel parks the worker the way the previous section showed, and the program's call simply has not returned yet.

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

**Scratch space in the program's memory.** Some rewrites need a structure the program never passed: the `timespec` that `ppoll` wants instead of `poll`'s milliseconds, or the `statx` buffer that becomes a `struct stat`. The kernel copies such structures from user addresses, so they must live in the program's memory, not in JavaScript. Each thread therefore gets 64 KiB of scratch space in its own process's memory, used as a stack: a call takes what it needs and gives it back on return. A stack because a signal handler can run while a system call is in progress. The kernel delivers signals on its way out of a system call, and it calls the handler from there, before that call has returned to the program: the handler's frames sit on top of the call's, on the same thread. The handler can make system calls of its own, and their scratch then sits on top of the interrupted call's, and is gone before that call continues. The scratch block comes from the page allocator of the next section, the first time a thread needs it. Running out of it, which would take signal handlers nested very deep, makes the runtime throw an error rather than write past it.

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

# Memory the kernel does not manage

**The problem.** On ordinary Linux, the kernel owns a process's address space. `mmap` finds a free range of addresses and makes it usable, `munmap` takes a range away again, and `brk` moves the end of the classic heap. The kernel can do this because it controls the page tables that map a process's addresses to memory. Here there are no page tables for the program's memory: it is a wasm memory, one flat array that the kernel reaches only through `copy_from_user` and `copy_to_user`. So the kernel has no way to hand out ranges of it, and the runtime answers `mmap` and its relatives itself; those calls never reach the kernel. A wasm memory also limits what any answer can be. It can grow at the end, but never shrink. Every address below its current size is readable and writable, so there are no holes and no read-only pages. Yet the C library's `malloc` asks for memory with `mmap`, and rustc maps files and allocates large blocks.

**A page allocator in the program's own memory.** The runtime hands out memory in 4 KiB pages and tracks them in a bitmap: one bit per page, for all 4 GiB that a 32-bit address can reach, 128 KiB in all. It is sized for the address space, not for what the browser will actually grant, which comes up at the end of this section. The bitmap lives in the program's own memory, right after `__heap_base`, the address where the linker's layout of the program ends.

<sl-table density="compact" stack>
<table aria-label="Layout of a process's memory: the program, the allocator's state, then pages handed out on request">
<thead><tr><th>From</th><th>Holds</th><th>Put there by</th></tr></thead>
<tbody>
<tr><td data-label="From"><code>0</code></td><td data-label="Holds">The program's data and stack</td><td data-label="Put there by">The linker</td></tr>
<tr><td data-label="From"><code>__heap_base</code></td><td data-label="Holds">A header: a marker that says the state exists, a lock, the memory size at the last look</td><td data-label="Put there by">The runtime, once per memory</td></tr>
<tr><td data-label="From"><code>+ 4 KiB</code></td><td data-label="Holds">The bitmap, 128 KiB</td><td data-label="Put there by">The runtime, once per memory</td></tr>
<tr><td data-label="From"><code>+ 132 KiB</code></td><td data-label="Holds">Pages handed out on request, as the memory grows</td><td data-label="Put there by">The runtime, for mmap</td></tr>
</tbody>
</table>
</sl-table>

The state sits in the program's memory, and not in JavaScript, because of threads. A process is one wasm instance, but a thread of that process is another instance of the same program, in a worker of its own, using the same shared memory. Each worker has its own JavaScript heap, so a bitmap kept in JavaScript would exist once per thread, and two threads could hand out the same page. In the shared memory it exists once per process. The first thread to arrive writes the marker; the others find it and use the same bitmap, under a lock built on `Atomics.wait` and `Atomics.notify`, JavaScript's primitives for sleeping on and waking at a memory address. And because `execve` gives the new program a fresh memory, the old program's allocator state is discarded along with it.

An allocation takes the first run of free pages that is long enough, and grows the memory when there is none. Freed pages go back into the bitmap for later allocations, but the memory itself stays as large as it ever got, because a wasm memory cannot shrink. Reuse needs one precaution: an anonymous mapping, one that is not backed by a file, must start out as zeros. Pages fresh from growth are zero already; reused pages still hold their previous contents, so the runtime clears them first.

Growth brings one surprise. JavaScript sees a wasm memory through a buffer object whose length is fixed when the buffer is made. When another thread grows the shared memory, Chromium can keep handing this worker the old, shorter buffer, and reads and writes past its end silently do nothing. So before it touches an address past the end of its buffer, the runtime calls `grow(0)`, which grows nothing but makes the engine replace the buffer with one of the current length:

```ts
let b = memory.buffer;
if (end > b.byteLength) {
  memory.grow(0);  // grows nothing; another thread may have grown it
  b = memory.buffer;
}
```

The animation follows the allocator with two threads of one process, and then the buffer that goes stale. Step through it with the buttons; each step repeats until you move on.

<figure class="anim" data-anim="memory" aria-label="Animation, in steps: two threads sharing one page allocator in their process's memory, and a write lost to a stale buffer until grow(0).">
  <div data-anim-host><div class="anim-stage"><img src="/img/posts/cargo-in-a-browser-tab/memory.png" width="1280" height="546" alt="Thread A has grown the memory to 80 MiB; thread B called grow(0), its buffer is now 80 MiB long, and its write at 70 MiB lands." /></div></div>
  <figcaption>The allocator's marker, lock and bitmap live in the program's memory, so every thread of the process uses the same one. Freed pages are reused, cleared first. A worker whose buffer predates another thread's growth loses writes past its end, until grow(0) makes the engine hand it a buffer of the current length.</figcaption>
</figure>
<script type="module" src="/anim/loader.js"></script>

**Everything else in terms of pages.**
- `brk` never moves. A successful `brk` returns the new end of the heap; this one always returns the old end, which the C library reads as a refusal. Its `malloc` then takes all its memory from `mmap`, so the heap lives in pages from the bitmap too.
- `munmap` clears the range's bits. The pages stay readable afterwards, because a wasm memory has no holes.
- A file mapping is a copy, read in full when it is mapped. When the mapping is shared and writable, meaning the program expects its writes to reach the file, the runtime keeps a descriptor for the file and writes the pages back on `msync`, `munmap`, `execve` and exit.
- `mremap` extends a block in place when the pages after it are free, and otherwise copies it.
- `mprotect` reports success and changes nothing, because there is no protection to change.

**Where it stops.** Each of these shortcuts has a visible edge:
- A mapping is a copy, not a view of the file. Two processes that map the same file do not see each other's writes, and a change to the file after it was mapped does not show up in the mapping.
- A guard page, the inaccessible page a thread library puts below a stack so that an overflow crashes, is ordinary memory here. A stack overflow therefore does not crash at the guard page; it writes on into whatever lies below.
- Memory a process frees is reused within that process, but goes back to the browser only when the process exits.
- The address space is smaller than 4 GiB in practice. When `execve` creates a process's memory, the kernel's JavaScript asks the browser to reserve room for growth to the module's maximum. If the browser refuses, it halves the request until the browser agrees. In our tests, a process could allocate about 960 MiB before `mmap` returned "out of memory".

# Threads, clone, and no fork

**The problem.** Linux creates processes and threads with variations of one call. `fork` copies the calling process, and both copies return from the same call, each continuing from the middle of the same function. `clone` can do the same, but can also share the memory instead of copying it and start the child on a new stack, which is how threads are made. `fork` relies on duplicating the caller's call stack, and a wasm program cannot do that: the engine keeps each function's return address and most of its local variables to itself, outside the memory the program can read. A new instance can only start at the top of a function, never halfway through one. And wasm has no instruction that starts a thread at all; on the web, every thread is a Web Worker that the page creates.

**A new task is a new worker.** WALI's `clone` differs from the Linux system call in one respect: it takes a function to run in the child, passed as an index into the module's table of functions. When a program clones, the kernel creates a task as usual, and the page's main thread creates a worker for it. The new worker instantiates the same program module, and the child starts in that function. Whether it shares its parent's memory depends on the `CLONE_VM` flag. With it, the new instance imports the same shared memory. Without it, the new worker copies the parent's memory into a new one before the child runs, while the parent waits.

Sharing hides a trap. Not all of a program's stack is the engine's: the data a function takes the address of lives on a stack in the program's own memory. Where that stack is, is held in `__stack_pointer`, a wasm global variable. A wasm global belongs to its instance and is not in memory, so every new instance gets its own copy, set to the initial value: the top of the stack the linker reserved, which is the very stack the parent is running on. A child that shared the parent's memory with that stack pointer would overwrite the parent's stack frames. The same goes for `__tls_base`, the global that says where the instance's thread-local variables live. So a child may share the memory only if the function it starts in first moves both globals to space of its own. The runtime cannot see that from the outside; the C library has to declare it, and the runtime acts on what it declares. That gives three paths:

<sl-table density="compact" stack>
<table aria-label="Three ways a WALI program starts a new task, and whether the new task shares its parent's memory">
<thead><tr><th>Path</th><th>Used by</th><th>Memory</th></tr></thead>
<tbody>
<tr><td data-label="Path">Thread spawn</td><td data-label="Used by">Threads, including Rust's</td><td data-label="Memory">Shared</td></tr>
<tr><td data-label="Path">Spawn a process</td><td data-label="Used by">Starting a program, as cargo starts rustc</td><td data-label="Memory">Shared until the child runs <code>execve</code></td></tr>
<tr><td data-label="Path">Any other clone</td><td data-label="Used by">Programs built against unpatched WALI musl</td><td data-label="Memory">A copy</td></tr>
</tbody>
</table>
</sl-table>

The first row is the WALI import `__wasm_thread_spawn`, which the C library's `pthread_create` calls. Its start function, by convention, reads a stack and a thread-local storage address from its argument and sets both globals before anything else, so the runtime always lets it share. It turns the import into a `clone` that shares memory, open files and signal handlers, as any Linux thread does, and the new worker calls the start function with the thread's ID and the argument.

The second row is how Rust's standard library starts programs. On Linux with musl, `std::process::Command` uses `posix_spawn`, the C library's combined fork-and-exec. It clones with `CLONE_VM` and `CLONE_VFORK`: the child borrows the parent's memory while the parent waits, and almost at once calls `execve`, which gives it a memory of its own. WALI's musl does not move the child's stack in its clone entry. The build used here carries a small patch that does, one of a handful of fixes to WALI's C library made for this project, and the patched library exports a marker function to say so. The runtime keeps `CLONE_VM` only for modules that export the marker. Any other module loses the flag, and its child gets a copy: correct, but slower, because the parent's whole memory is copied.

**No `fork`.** A real `fork` needs the child to continue from inside the parent's `fork` call, which a fresh instance cannot do. The runtime answers it with `ENOSYS`, "function not implemented". `setjmp` and `longjmp` fail for a related reason. The `execve` section showed a JavaScript exception unwinding a program's frames, but that exception is caught outside the program, by the worker. `longjmp` has to land inside the program, in the function that called `setjmp`, and catching an unwind there needs the compiler to emit wasm's exception handling for it. The C library used here implements both as runtime imports instead. So `setjmp` returns once, as normal, and `longjmp` ends the process with status 134, the status of a program that aborted, after a message on the console.

The animation shows the three cases side by side with the memory they use: a thread, a program started with `posix_spawn`, and `fork`. Step through it with the buttons; each step repeats until you move on.

<figure class="anim" data-anim="threads" aria-label="Animation, in steps: a thread sharing its process's memory, a program started with posix_spawn, and why fork cannot work.">
  <div data-anim-host><div class="anim-stage"><img src="/img/posts/cargo-in-a-browser-tab/threads.png" width="1280" height="452" alt="Two workers, each with an instance of the same program, share one memory; each instance's stack pointer points at its own stack in that memory." /></div></div>
  <figcaption>A new thread is a new instance of the same module over the same memory, and must set its own stack pointer before it runs. A spawned child borrows its parent's memory until execve gives it one of its own. A fork would have to copy the engine's stack, which no program can reach.</figcaption>
</figure>

**Where it stops.** A program that calls `fork` gets an error, and so does Rust code that ends up on the `fork` path: `Command::spawn` returns an error with "function not implemented". `Command` takes that path when it cannot use `posix_spawn`: with a `pre_exec` hook (code to run in the child before `execve`), a user or group to switch to, or a `chroot`. Two of the toolchain's patches exist for this. The standard library's search for the program on `PATH`, which normally sends some spawns down the `fork` path, is done before the spawn instead. And cargo's jobserver, which shares build slots with rustc, no longer installs a `pre_exec` hook. With those, cargo and rustc stay on `posix_spawn`, and their builds run. A C program that recovers from errors with `longjmp` ends instead. Every thread and every process is a Web Worker with its own instance of the program, heavier than a Linux thread. And a program built against unpatched WALI musl pays for a full copy of its memory every time it starts another program.

# Signals

**The problem.** A signal interrupts a program: Ctrl-C sends `SIGINT`, a finished child sends its parent `SIGCHLD`, a timer sends `SIGALRM`. A program can install a handler for a signal with `sigaction`, a function to run when the signal arrives; without one, the kernel applies a default action, which for `SIGINT` and `SIGTERM` is to end the process. On ordinary Linux the kernel delivers a signal by rewriting the interrupted program's state. On its way back to the program, it saves the registers on the program's stack and points the instruction pointer at the handler. When the handler returns, it lands in a small piece of code that makes the `rt_sigreturn` system call, and the kernel restores the saved registers. None of that is possible in wasm. Nothing outside an instance can change where it is executing, and the engine owns the call stack.

**The handler as a function call.** So the wasm kernel calls the handler instead. It checks for pending signals on its way out of every system call, like any Linux. When it finds one with a handler, it asks the worker to call the handler, which the program registered as an index into its function table, the same way `clone` names its child's function. That happens before the system call returns to the program. The handler runs, can make system calls of its own, and returns into the kernel. The kernel then does what `rt_sigreturn` would have done: it restores the signal mask, the set of signals blocked while a handler runs, and the interrupted call's state. The call then ends as it would on Linux: it is restarted, or returns `EINTR` ("interrupted"), depending on the call and on how the handler was installed: with the `SA_RESTART` flag, most calls start again. `rt_sigreturn` remains one of WALI's imports, because the C library refers to it, and the import check requires every import to exist. The runtime implements it as a call that does nothing.

A task that is blocked in the kernel, in a `read` from the terminal or in `sleep`, does not need to come out by itself. The signal wakes it, its call is interrupted, and the steps above follow. Without a handler, the default action applies on that same way out of the kernel. When it ends the process, the task's last switch away from its CPU stops its worker: the worker throws, the exception unwinds the program and the kernel together, and the worker ends.

The animation follows one Ctrl-C three times: on ordinary Linux, here during a `read`, and here during a loop that makes no system calls. Step through it with the buttons; each step repeats until you move on.

<figure class="anim" data-anim="signals" aria-label="Animation, in steps: a Ctrl-C delivered on ordinary Linux, on this machine during a read, and during a loop without system calls.">
  <div data-anim-host><div class="anim-stage"><img src="/img/posts/cargo-in-a-browser-tab/signals.png" width="1280" height="640" alt="The worker's call stack, from the bottom: main, read, the runtime's SYS_read, the kernel's system call, and on top the program's signal handler." /></div></div>
  <figcaption>On Linux the kernel saves the registers on the program's stack and points the instruction pointer at the handler. Here the program, the runtime's translation and the kernel are calls on one worker's stack, and the kernel calls the handler on top of them before the read returns. A loop that never calls the kernel never receives the signal.</figcaption>
</figure>

<sl-table density="compact" stack>
<table aria-label="How signal delivery differs between ordinary Linux and this machine">
<thead><tr><th>Step</th><th>Ordinary Linux</th><th>Here</th></tr></thead>
<tbody>
<tr><td data-label="Step">Handler starts</td><td data-label="Ordinary Linux">Kernel points the instruction pointer at it</td><td data-label="Here">Kernel calls it as a function</td></tr>
<tr><td data-label="Step">Handler ends</td><td data-label="Ordinary Linux">A return system call restores the registers</td><td data-label="Here">The call returns; the kernel restores the rest</td></tr>
<tr><td data-label="Step">Interrupted registers (context)</td><td data-label="Ordinary Linux">Readable and writable</td><td data-label="Here">All zeros</td></tr>
<tr><td data-label="Step">Task that only computes</td><td data-label="Ordinary Linux">Interrupted by the timer</td><td data-label="Here">Waits for its next system call</td></tr>
<tr><td data-label="Step">Access outside memory</td><td data-label="Ordinary Linux">A signal, which a handler can catch</td><td data-label="Here">The process ends; no handler runs</td></tr>
</tbody>
</table>
</sl-table>

The runtime's part is the conversion. `sigaction` takes a flag, `SA_SIGINFO`, that asks for a handler with two extra arguments. The first points to a `siginfo` structure: who sent the signal, and for `SIGCHLD` which child ended and how. As the translation section mentioned, its layout differs between the kernel and WALI. So when the kernel asks the worker to run such a handler, the runtime fetches the kernel's copy of `siginfo` through a function the kernel exports for this, rewrites it into scratch space, and calls the handler with the rewritten copy. The second argument points to a context with the interrupted registers, which on x86-64 a handler can read and even change. Here there are no registers to report, so the runtime passes a zeroed block of the right size. `sigaction` itself is converted too, because its flags field is 64 bits wide in WALI and 32 in the kernel.

**Where it stops.**
- A task that only computes receives nothing until its next system call, as the machine section explained for the timer. Ctrl-C stops a running `cargo build` because cargo and rustc make system calls constantly, and a graceful shutdown on `SIGTERM` works for the same reason. A loop that never makes a system call cannot be stopped from inside the machine; it holds the CPU and the terminal until the page is reloaded, which restarts the machine.
- A signal for a whole process, rather than one thread, is handled by one of its threads on the way out of the kernel. If the thread the kernel picks is computing, the signal waits for it.
- Code that reads or edits the interrupted registers gets zeros and changes nothing. The JVM relies on that to turn a fault into a `NullPointerException`, and Go to preempt goroutines. cargo and rustc do not, and they run.
- A fault is not a signal. Wasm stops at a *trap*: an access outside the memory, an `unreachable` instruction, an integer division by zero. A trap ends the program's call stack at once. The kernel ends the process and reports it to its parent as killed by `SIGSEGV`, whatever the trap was, and no handler runs. A null pointer is not even a fault: address 0 is inside the memory, so a write through it succeeds silently.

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
<tr><td data-label="Part">WALI's C library, with the patches from this post</td><td data-label="Repository"><a href="https://github.com/dlouwers/wali-musl-libc/tree/course">wali-musl-libc</a>, branch <code>course</code></td><td data-label="Licence">MIT</td></tr>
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
