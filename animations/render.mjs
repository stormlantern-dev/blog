// Renders the still that an animation's figure shows before its script runs
// (and in feed readers), into the post's image folder. The animation itself
// runs in the page: npm run build:web. Run in the dev container:
//   apt-get install -y libnss3 libdbus-1-3 libatk1.0-0 libgbm-dev libasound2 libxrandr2 \
//     libxkbcommon-dev libxfixes3 libxcomposite1 libxdamage1 libatk-bridge2.0-0 libpango-1.0-0 libcairo2 libcups2
//   cd animations && npm install && npx remotion browser ensure && npm run render
import { bundle } from "@remotion/bundler";
import { renderStill, selectComposition } from "@remotion/renderer";
import { copyFileSync, mkdirSync } from "node:fs";
import path from "node:path";

const here = path.dirname(new URL(import.meta.url).pathname);
const fonts = path.join(here, "../node_modules/@dlouwers/stormlantern-tokens/dist/fonts");
mkdirSync(path.join(here, "public"), { recursive: true });
for (const f of ["Geist-wght.woff2", "GeistMono-wght.woff2"]) copyFileSync(path.join(fonts, f), path.join(here, "public", f));

// composition, post image folder, file name, frame (steps are 90 frames;
// signals step 9 is the handler on top of the system call)
const jobs = [
  ["signals-still", "cargo-in-a-browser-tab", "signals.png", 8 * 90 + 89],
  // Start-up: the runtime holds argv and envp, the kernel's block is gone
  ["startup-still", "cargo-in-a-browser-tab", "startup.png", 5 * 90 + 89],
  // Threads: both instances run, each on its own stack
  ["threads-still", "cargo-in-a-browser-tab", "threads.png", 3 * 90 + 89],
  // Memory: after grow(0), the write lands
  ["memory-still", "cargo-in-a-browser-tab", "memory.png", 9 * 90 + 89],
];

const serveUrl = await bundle({ entryPoint: path.join(here, "src/index.ts") });
for (const [id, folder, file, frame] of jobs) {
  const out = path.join(here, "../public/img/posts", folder);
  mkdirSync(out, { recursive: true });
  const composition = await selectComposition({ serveUrl, id });
  await renderStill({ composition, serveUrl, frame, imageFormat: "png", output: path.join(out, file) });
  console.log(`${id}: ${file}`);
}
