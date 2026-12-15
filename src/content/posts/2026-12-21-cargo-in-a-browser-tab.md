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

It is not an emulator. JSLinux and v86 emulate an x86 processor in JavaScript and boot an ordinary Linux on it, so every guest instruction is interpreted or translated at run time. Here the kernel and the programs are both WebAssembly, compiled to machine code by the browser's own wasm compiler. What makes that work is about fourteen hundred lines of TypeScript between two projects that were never meant for each other. This post is about that piece, the runtime in between: what each part of it solves, how, and where it stops.

I assume you know what a system call, a process and `mmap` are, and roughly what WebAssembly is: a portable bytecode whose program sees one flat array of bytes as its memory, which browsers compile to machine code. Nothing more.

# Two halves that do not fit

**The problem.** The Rust compiler and cargo are ordinary Linux programs. cargo starts `rustc` as a child process and waits for it; `rustc` starts the linker. They talk through pipes, use threads, ask the terminal for its size and expect Ctrl-C to stop them. Running them in a browser needs two things: something that provides all of that, and a way to compile the programs for it.

Two existing projects each solve one half.

**The kernel: linux-wasm.** tombl's [Linux WebAssembly port](https://github.com/tombl/linux) treats wasm as one more processor architecture, next to arm64 and riscv. The scheduler, the file systems, pipes, signals and the page cache are the real Linux code, compiled to a wasm module; kernel threads [run as JavaScript workers](https://github.com/tombl/linux), and programs start through binfmt, the kernel's mechanism for choosing how to load an executable. I use a fork of it at Linux 7.1, built unchanged. Programs for this kernel are normally built against tombl's own port of musl, the C library, and speak the kernel's native system-call interface: the generic 32-bit one that newer Linux architectures share.

**The programs: WALI.** The [WebAssembly Linux Interface](https://github.com/arjunr2/WALI) is a research project ([paper](https://dl.acm.org/doi/10.1145/3689031.3717470)). It is deliberately thin: a wasm module imports one function per Linux system call, named after the x86-64 call (`SYS_openat`, `SYS_clone`, `SYS_rt_sigaction`), and calls it the way C code calls the kernel. Rust has a target for it, [`wasm32-wali-linux-musl`](https://doc.rust-lang.org/rustc/platform-support/wasm32-wali-linux.html), tier 3, with a musl port of its own. That target is what makes cargo and rustc compilable for wasm at all; the toolchain in the course is the Rust nightly source with a set of patches on top. WALI's own engine is a standalone runtime that passes each call on to the Linux it runs on. It is not a browser, and it is not a kernel.

**Why not WASI.** WASI is the better-known system interface for wasm, but it is built around handing a module only the files and sockets it was given, and it has no processes: no fork, no exec, no signals. Threads are an [early-stage proposal](https://github.com/WebAssembly/WASI/blob/main/docs/Proposals.md). cargo cannot do its job without starting rustc.

**The gap.** A WALI program expects a host that behaves like 64-bit x86 Linux. The wasm kernel speaks its own 32-bit interface and expects programs built against its own C library. The runtime sits in between: it runs WALI modules as ordinary processes of the wasm kernel, and translates every call they make. The toolchain stays on an upstream Rust target, with a few small patches to WALI's C library, and the kernel stays unmodified. Everything that does not fit is in the runtime, and the rest of this post is about what that turned out to be.

# The machine

**The problem.** Linux assumes processors that run at the same time, share memory, and can stop and wait: a task that has nothing to do sleeps until something wakes it. JavaScript in a page has none of that. The page runs on one thread, its event loop, which must never block. Web Workers add threads, but each one has its own memory and talks to the others only through messages.

The JavaScript half of tombl's project bridges this, and the runtime builds on it unchanged, apart from a few small hooks that come up later.

**One kernel, many workers.** The kernel is one wasm module, and its memory is one *shared* wasm memory: a `SharedArrayBuffer`, the browser's kind of memory that several workers can see at once. Every kernel task gets a Web Worker of its own. That worker instantiates the same kernel module over that same memory, so all of them run one kernel, and the kernel's data structures are the same bytes for each.

A task does not run whenever its worker likes. The kernel is configured with a number of logical CPUs, and a CPU is a token. When the scheduler switches from task A to task B, A's worker hands its CPU to B by writing B's state word in shared memory and waking B's worker. Then A's worker blocks on its own state word until it gets a CPU back:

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

**The devices are in the page.** The kernel's disks, console and random-number source are virtio devices, the standard interface that virtual machines use for their hardware. Here the other side of each device is JavaScript in the page: the console is the terminal you type in, a block device holds the toolchain, a file-system share holds the course files, and the entropy device reads from the browser's random-number generator.

The diagram shows how the parts fit together.

<figure class="d2-diagram" role="img" aria-label="The page holds the terminal and the virtio devices, connected to the shared kernel memory. Two Web Workers, for cargo and for rustc, each hold the kernel and the program; both kernels use the one kernel memory, and each program has a memory of its own.">
  <img src="/img/diagrams/cargo-in-a-browser-tab-machine.svg" alt="" />
  <figcaption>Every worker runs the same kernel over the same kernel memory. A worker that runs a process also holds the program, with that process's own memory beside it.</figcaption>
</figure>

**Where it stops: cross-origin isolation.** Browsers give a page `SharedArrayBuffer` only when it is *cross-origin isolated*: its server sends two headers, `Cross-Origin-Opener-Policy: same-origin` and `Cross-Origin-Embedder-Policy: require-corp`, which promise that nothing from another site is loaded into the page without consent. This is a defence against Spectre-style timing attacks, which shared memory makes easier ([MDN](https://developer.mozilla.org/en-US/docs/Web/JavaScript/Reference/Global_Objects/SharedArrayBuffer#security_requirements)). This blog is static files on GitHub Pages, which cannot set custom headers (it is an [open request](https://github.com/orgs/community/discussions/13309) since 2022), and a `<meta http-equiv>` tag cannot set these two either. So the course page registers a service worker, the browser's programmable proxy for a site, which adds the two headers to every response, and reloads once. If that fails, the page has no shared memory and the machine cannot start. There is no fallback that would run a kernel without one.

# A process is a wasm instance

**The problem.** On a normal machine a process is an address space: the kernel gives it page tables, and switching processes switches page tables. WebAssembly has nothing like that. A wasm module sees one linear memory, and a pointer is just an index into it. A program cannot reach any memory outside its own, and the kernel cannot reach into the program's memory with an ordinary pointer either. A running module cannot replace its own code, so `execve`, which swaps the program inside a process for another one, has no direct counterpart.

**One instance, one memory.** In tombl's design a process is a wasm *instance*: the program module, instantiated with a memory of its own. That memory is a separate shared wasm memory, not part of the kernel's. The program runs in the same worker as its kernel task, and its imports point straight at that worker's kernel instance. A system call is therefore a plain function call from one wasm instance into another, on the same thread. No message is posted and nothing is serialised. If the call has to wait, for input from the terminal say, the kernel parks the worker the way the previous section showed, and the program's call simply has not returned yet.

When the kernel needs the program's bytes, for the buffer of a `write` or the path of an `open`, it cannot dereference the pointer. Linux already routes every such access through a few functions, `copy_from_user` and `copy_to_user`, because user pointers cannot be trusted on any architecture. On wasm those become imports: JavaScript in the worker copies the bytes between the program's memory and the kernel's.

The diagram follows one `read` from the terminal, with the runtime's translation in the middle (more on that in the next section).

<figure class="d2-diagram" role="img" aria-label="Sequence: the program calls the runtime's SYS_read; the runtime calls the kernel's syscall entry; the kernel finds no input and parks the worker; the console in the page delivers a key press and the kernel wakes; it copies the byte into the program's memory; the count returns to the runtime and then to the program.">
  <img src="/img/diagrams/cargo-in-a-browser-tab-syscall.svg" alt="" />
  <figcaption>A read is a chain of ordinary calls on one worker. The only wait is inside the kernel, in step 3, and in step 5 the byte reaches the program's memory as a copy that JavaScript in the worker makes.</figcaption>
</figure>

**execve by exception.** Starting a new program goes through binfmt as usual. The kernel reads the executable from the file system and hands its bytes to the worker. The worker compiles them with `WebAssembly.Module`, and allocates a fresh memory sized from what the module asks for and the process's memory limit. Then the kernel commits to the exec, and the worker creates the new instance. What is left is the old program, which is still on the JavaScript call stack, in the middle of its `execve` call. The worker's system-call wrapper notices that the instance changed under it and throws:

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

The throw unwinds the old program's frames. The loop at the bottom of the worker catches it and calls `_start` of the new instance. The old instance and its memory are left to the garbage collector.

**Where the runtime comes in.** Before the worker instantiates anything, it checks the module. It must import exactly one memory, shared, with a maximum size, and every other import must be one the worker can supply. tombl's worker supplies the imports of its own C library. The runtime adds a hook here: a module that imports from the `wali` namespace gets the runtime's imports instead, and the check accepts exactly the WALI calls the runtime implements. Programs for both interfaces can run side by side on one kernel.

**Where it stops.** A module that fails the check is refused before it runs. `execve` returns `ENOEXEC`, "exec format error". A program that would call an unimplemented system call therefore fails at start-up, with an error that names the problem, instead of crashing halfway through a build.

# Translating system calls

**The problem.** A WALI program and the wasm kernel both speak Linux, but not the same Linux. WALI takes its system calls from x86-64: their names, their argument conventions, and the layouts of the structures they pass, with one twist: pointers and sizes stay 32 bits wide, while `long` is 64 bits ([Rust's target notes](https://doc.rust-lang.org/rustc/platform-support/wasm32-wali-linux.html)). The kernel is a 32-bit Linux of the generic kind that newer architectures use. It has no `open` or `stat`, only their newer forms. It numbers its calls differently, takes 64-bit values as two 32-bit halves, and lays out several structures differently. Pass a WALI call through unchanged, and the kernel either refuses it or, worse, accepts it and reads the wrong bytes.

**One function per call.** The runtime supplies every `wali` import as a small JavaScript function, about 170 system calls in all. Each one rewrites the call into the kernel's terms and calls the kernel's system-call entry, which the previous section showed. Most are one line. The table lists the kinds of rewriting, with an example of each.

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

The rows need a word each. The kernel's `read` is call 63, where x86-64 numbers it 0. `open` adds a flag that 32-bit Linux needs for files over 2 GiB. `pread64` gets its offset as two 32-bit halves. `poll` takes milliseconds, but `ppoll_time64` wants a 64-bit `timespec`. `stat` becomes `statx`, whose answer is rewritten into x86-64's 144-byte `struct stat`. And the socket timeout options exist in a variant with 64-bit times.

Three of them, from the runtime and trimmed, show the pattern. `K` is the kernel's entry, `lo` and `hi` split a 64-bit value, and `R` widens the result back to the 64-bit return value WALI expects:

```ts
SYS_read:    (fd, buf, n) => R(K(NR.read, fd, buf, n)),
SYS_pread64: (fd, buf, n, off) => R(K(NR.pread64, fd, buf, n, lo(off), hi(off))),
SYS_open:    (path, flags, mode) => sys.SYS_openat(AT_FDCWD, path, flags, mode),
```

A few calls need more than a rename. `dup2(fd, fd)` must succeed when the descriptor is open, but its replacement `dup3` refuses equal descriptors, so that case becomes a check with `fcntl`. Signal information has its fields at offset 12 in the kernel's 32-bit layout and at 16 in WALI's, so every handler that asks for it gets a converted copy. Pointers arrive from wasm as signed 32-bit numbers, and the runtime treats them as unsigned, or an address above 2 GiB would come out negative.

**Scratch space in the program's memory.** Some rewrites need a structure the program never passed: the `timespec` that `ppoll` wants instead of `poll`'s milliseconds, or the `statx` buffer that becomes a `struct stat`. The kernel copies such structures from user addresses, so they must live in the program's memory, not in JavaScript. Each thread therefore gets 64 KiB of scratch space in its own process's memory, used as a stack: a call takes what it needs and gives it back on return. A stack because a signal handler can run while a system call is in progress, make system calls of its own, and return. Its scratch then sits on top of the interrupted call's, and is gone before that call continues.

```ts
// scoped() gives the scratch back when the call returns
SYS_poll: (fds, nfds, ms) => scoped(() => {
  let ts = 0;
  if (ms >= 0) {
    ts = salloc(16);  // a timespec in the program's memory
    st64(ts, Math.floor(ms / 1000));
    st64(ts + 8, (ms % 1000) * 1e6);
  }
  return R(K(NR.ppoll_time64, fds, nfds, ts, 0, 8));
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

**Where it stops.** A program that calls `fork` gets an error, and so does Rust code that ends up on the `fork` path: `Command::spawn` returns an error with "function not implemented". `Command` takes that path when it cannot use `posix_spawn`, which happens with a `pre_exec` hook, a user or group to switch to, a `chroot`, or a changed `PATH` together with a bare program name. cargo and rustc, as the course uses them, stay off it; their builds run. A C program that recovers from errors with `longjmp` ends instead. Every thread and every process is a Web Worker with its own instance of the program, heavier than a Linux thread. And a program built against unpatched WALI musl pays for a full copy of its memory every time it starts another program.
