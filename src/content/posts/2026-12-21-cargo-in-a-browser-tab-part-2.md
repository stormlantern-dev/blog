---
title: "cargo in a browser tab, part 2: memory, threads and signals"
date: 2026-12-21
summary: "Once a Linux process is a wasm instance, the kernel cannot hand out its memory, a thread is a second instance in another worker, fork is impossible, and a signal handler is a function call on top of a system call. How the runtime handles each, and where it stops."
tags: [webassembly, linux, rust]
draft: false
cover: /img/posts/cargo-in-a-browser-tab-part-2/cover.png
coverAlt: "Isometric illustration on a dark navy grid. On the left, a long strip of tiles lies on the floor, some glowing teal and one orange. Two glass cubes on pedestals are wired to the same strip, and on the right a coral trace ends on the glowing top card of a small stack."
---

[Part one](/posts/2026-12-15-cargo-in-a-browser-tab/) set up the machine. tombl's port of Linux to WebAssembly runs every kernel task in a Web Worker of its own, and programs are built for WALI, an interface that gives a wasm module one import per Linux system call, modelled on x86-64. A process is a wasm instance with a memory of its own, and the runtime between program and kernel translates each call into the kernel's terms.

This part is about three things that work differently once a process is a wasm instance: its memory, its threads and its signals. I assume you know what a system call, a process and `mmap` are, and roughly what WebAssembly is.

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

**No `fork`.** A real `fork` needs the child to continue from inside the parent's `fork` call, which a fresh instance cannot do. The runtime answers it with `ENOSYS`, "function not implemented". `setjmp` and `longjmp` fail for a related reason. Part one showed a JavaScript exception unwinding a program's frames, but that exception is caught outside the program, by the worker. `longjmp` has to land inside the program, in the function that called `setjmp`, and catching an unwind there needs the compiler to emit wasm's exception handling for it. The C library used here implements both as runtime imports instead. So `setjmp` returns once, as normal, and `longjmp` ends the process with status 134, the status of a program that aborted, after a message on the console.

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

The runtime's part is the conversion. `sigaction` takes a flag, `SA_SIGINFO`, that asks for a handler with two extra arguments. The first points to a `siginfo` structure: who sent the signal, and for `SIGCHLD` which child ended and how. As part one mentioned, its layout differs between the kernel and WALI. So when the kernel asks the worker to run such a handler, the runtime fetches the kernel's copy of `siginfo` through a function the kernel exports for this, rewrites it into scratch space, and calls the handler with the rewritten copy. The second argument points to a context with the interrupted registers, which on x86-64 a handler can read and even change. Here there are no registers to report, so the runtime passes a zeroed block of the right size. `sigaction` itself is converted too, because its flags field is 64 bits wide in WALI and 32 in the kernel.

**Where it stops.**
- A task that only computes receives nothing until its next system call, as part one explained for the timer. Ctrl-C stops a running `cargo build` because cargo and rustc make system calls constantly, and a graceful shutdown on `SIGTERM` works for the same reason. A loop that never makes a system call cannot be stopped from inside the machine; it holds the CPU and the terminal until the page is reloaded, which restarts the machine.
- A signal for a whole process, rather than one thread, is handled by one of its threads on the way out of the kernel. If the thread the kernel picks is computing, the signal waits for it.
- Code that reads or edits the interrupted registers gets zeros and changes nothing. The JVM relies on that to turn a fault into a `NullPointerException`, and Go to preempt goroutines. cargo and rustc do not, and they run.
- A fault is not a signal. Wasm stops at a *trap*: an access outside the memory, an `unreachable` instruction, an integer division by zero. A trap ends the program's call stack at once. The kernel ends the process and reports it to its parent as killed by `SIGSEGV`, whatever the trap was, and no handler runs. A null pointer is not even a fault: address 0 is inside the memory, so a write through it succeeds silently.

# Next

Part three, on 28 December, covers how a program gets its arguments and environment, what PID 1 does, what all of this costs next to a native build, and where each part of it lives.
