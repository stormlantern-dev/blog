#!/usr/bin/env node
// Downloads each interactive lesson site pinned in lessons.json and unpacks it
// into public/lessons/<name>/, so Astro serves it in dev and copies it into
// dist/ on build. The lesson sites are built and released in their own
// repositories; the blog never commits their binaries.
//
// The pin is the trust boundary: the archive must match the SHA-256 recorded
// in this repository, or the script fails and nothing is unpacked. A checksum
// file published next to the release would prove nothing, because whoever can
// replace the archive can replace that file too.
//
// Usage: node scripts/fetch-lessons.mjs   (skips a site already at its pin)

import { createHash } from 'node:crypto';
import { execFileSync } from 'node:child_process';
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';

const root = path.resolve(import.meta.dirname, '..');
const pins = JSON.parse(await readFile(path.join(root, 'lessons.json'), 'utf8'));

for (const [name, pin] of Object.entries(pins)) {
  if (!/^[a-z0-9-]+$/.test(name)) throw new Error(`lesson name "${name}" must be lowercase letters, digits and dashes`);
  for (const key of ['repo', 'tag', 'asset']) {
    if (typeof pin[key] !== 'string' || pin[key] === '') throw new Error(`${name}: "${key}" is missing in lessons.json`);
  }
  if (!/^[0-9a-f]{64}$/.test(pin.sha256 ?? '')) throw new Error(`${name}: "sha256" in lessons.json is not a pinned SHA-256`);

  const dest = path.join(root, 'public', 'lessons', name);
  const marker = path.join(dest, '.pin');
  const want = `${pin.repo}@${pin.tag} ${pin.sha256}\n`;
  if ((await readFile(marker, 'utf8').catch(() => '')) === want) {
    console.log(`${name}: already at ${pin.tag}`);
    continue;
  }

  const url = `https://github.com/${pin.repo}/releases/download/${encodeURIComponent(pin.tag)}/${encodeURIComponent(pin.asset)}`;
  const res = await fetch(url);
  if (!res.ok) throw new Error(`${name}: ${url} returned ${res.status}`);
  const archive = Buffer.from(await res.arrayBuffer());

  const got = createHash('sha256').update(archive).digest('hex');
  if (got !== pin.sha256) {
    throw new Error(`${name}: SHA-256 mismatch for ${url}\n  pinned ${pin.sha256}\n  got    ${got}`);
  }

  const work = await mkdtemp(path.join(tmpdir(), `lesson-${name}-`));
  try {
    const file = path.join(work, pin.asset);
    await writeFile(file, archive);
    await rm(dest, { recursive: true, force: true });
    await mkdir(dest, { recursive: true });
    execFileSync('tar', ['-xzf', file, '-C', dest, '--no-same-owner']);
    await writeFile(marker, want);
  } finally {
    await rm(work, { recursive: true, force: true });
  }
  console.log(`${name}: ${pin.tag} unpacked into public/lessons/${name}/ (${(archive.length / 1e6).toFixed(1)} MB archive)`);
}
