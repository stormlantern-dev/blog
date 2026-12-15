// Renders every animation in light and dark, as MP4 (H.264, faststart) with
// a JPEG poster, into the post's image folder. Run in the dev container:
//   apt-get install -y libnss3 libdbus-1-3 libatk1.0-0 libgbm-dev libasound2 libxrandr2 \
//     libxkbcommon-dev libxfixes3 libxcomposite1 libxdamage1 libatk-bridge2.0-0 libpango-1.0-0 libcairo2 libcups2
//   cd animations && npm install && npx remotion browser ensure && npm run render
import { bundle } from "@remotion/bundler";
import { renderMedia, renderStill, selectComposition } from "@remotion/renderer";
import { copyFileSync, mkdirSync, renameSync, rmSync } from "node:fs";
import { execFileSync } from "node:child_process";
import path from "node:path";

const here = path.dirname(new URL(import.meta.url).pathname);
const fonts = path.join(here, "../node_modules/@dlouwers/stormlantern-tokens/dist/fonts");
mkdirSync(path.join(here, "public"), { recursive: true });
for (const f of ["Geist-wght.woff2", "GeistMono-wght.woff2"]) copyFileSync(path.join(fonts, f), path.join(here, "public", f));

// id prefix → [post image folder, poster frame]
const jobs = { signals: ["cargo-in-a-browser-tab", 540] };
const only = process.argv[2];

const serveUrl = await bundle({ entryPoint: path.join(here, "src/index.ts") });
for (const [name, [folder, posterFrame]] of Object.entries(jobs)) {
  if (only && only !== name) continue;
  const out = path.join(here, "../public/img/posts", folder);
  mkdirSync(out, { recursive: true });
  for (const id of ["light", "dark", "tall-light", "tall-dark"].map((v) => `${name}-${v}`)) {
    const composition = await selectComposition({ serveUrl, id });
    const tmp = path.join(out, `${id}.tmp.mp4`), mp4 = path.join(out, `${id}.mp4`);
    await renderMedia({ composition, serveUrl, codec: "h264", crf: 26, outputLocation: tmp });
    execFileSync("npx", ["remotion", "ffmpeg", "-y", "-loglevel", "error", "-i", tmp, "-c", "copy", "-movflags", "+faststart", mp4], { cwd: here });
    rmSync(tmp);
    await renderStill({ composition, serveUrl, frame: posterFrame, imageFormat: "jpeg", jpegQuality: 85, output: path.join(out, `${id}-poster.jpg`) });
    console.log(`${id}: done`);
  }
}
