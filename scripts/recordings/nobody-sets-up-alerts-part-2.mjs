// Screen recordings for "Nobody sets up alerts, part 2".
//
// Records against a local investor-buddy dev server running the demo
// portfolio (invented holdings, never the author's) and the real language
// model, so each take differs a little. Kept so the clips can be re-made
// when the app changes.
//
//   # in the investor-buddy devcontainer, with a Vertex project set:
//   IBUDDY_GEMINI_PROJECT=<project> IBUDDY_DB_PATH=/tmp/blog-recording.db \
//     ./scripts/dev-server.sh --port 8080
//
//   # on the host, from this repository:
//   PLAYWRIGHT_DIR=<investor-buddy>/playwright \
//     node scripts/recordings/nobody-sets-up-alerts-part-2.mjs <clip> [out-dir]
//
// <clip> is "replaced", "why" or "peek" (a screenshot of the start state).
// Use a fresh database: the clips assume an empty list of alerts.
// Output: <out-dir>/<clip>.webm; convert with ffmpeg (see the blog-post skill).

import { createRequire } from "node:module";
import path from "node:path";
import fs from "node:fs";
import { cursorInit, park, glide, glideClick } from "./record-cursor.mjs";

const require = createRequire(path.join(process.env.PLAYWRIGHT_DIR ?? ".", "package.json"));
const { chromium } = require("playwright");

const BASE = process.env.BASE_URL ?? "http://127.0.0.1:8080";
const VIEWPORT = { width: 1100, height: 1020 }; // the same as part one's clips
const [clip = "peek", outDir = "recordings-out"] = process.argv.slice(2);
fs.mkdirSync(outDir, { recursive: true });

const browser = await chromium.launch();

// Sign in and load the demo portfolio off camera, then hand the session to
// the recording context.
async function setup() {
  const ctx = await browser.newContext({ baseURL: BASE, viewport: VIEWPORT });
  const page = await ctx.newPage();
  await page.goto("/auth/dev-login");
  await page.getByRole("button", { name: "dirk@example.com" }).click();
  await page.waitForURL(/\/(welcome)?$/);
  const r = await page.request.post("/dev/saxo/fixture/demo");
  if (!r.ok()) throw new Error(`demo fixture: ${r.status()}`);
  await page.goto("/"); // the dashboard takes the first snapshot
  await page.waitForLoadState("networkidle");
  // Start from an empty list, whatever an earlier take left behind.
  await page.goto("/alerts");
  for (const id of await page.locator("#alerts tr[data-alert-rule]").evaluateAll((els) => els.map((el) => el.getAttribute("data-alert-rule")))) {
    await page.request.post(`/alerts/${id}/delete`, { maxRedirects: 0 });
  }
  return { ctx, page };
}

// An alert set up off camera, through the same chat and confirm.
async function addAlert(page, message) {
  let r = await page.request.post("/alerts/chat", { form: { message } });
  const sent = await r.json();
  const p = sent.proposals?.[0];
  if (!p) throw new Error(`no proposal for "${message}": ${JSON.stringify(sent).slice(0, 300)}`);
  r = await page.request.post(`/alerts/chat/${sent.conversation_id}/proposals/${p.id}/confirm`);
  if (!r.ok()) throw new Error(`confirm: ${r.status()}`);
  const applied = await r.json();
  await page.request.post(`/alerts/chat/${sent.conversation_id}/close`);
  return applied.rule_id;
}

// Chrome that belongs to development, not to the app, is hidden for the
// recording only. Spellcheck underlines are switched off.
const tidy = () => {
  const css = document.createElement("style");
  css.textContent = "ib-env-banner, ib-footer-bar { display: none !important; }";
  document.addEventListener("DOMContentLoaded", () => {
    document.head.appendChild(css);
    document.querySelectorAll("textarea, input").forEach((el) => (el.spellcheck = false));
  });
};

async function recorder(storageState) {
  const ctx = await browser.newContext({
    baseURL: BASE, viewport: VIEWPORT, storageState,
    recordVideo: { dir: outDir, size: VIEWPORT },
  });
  await ctx.addInitScript(cursorInit);
  await ctx.addInitScript(tidy);
  return ctx;
}

const chat = (page) => page.locator("#alerts-chat");

async function say(page, text) {
  const input = chat(page).getByRole("textbox", { name: "Your message" });
  await glideClick(page, input);
  await input.pressSequentially(text, { delay: 45 });
  await page.waitForTimeout(300);
  await input.press("Enter");
}

async function finish(ctx, page, name) {
  const video = page.video();
  await ctx.close();
  const to = path.join(outDir, `${name}.webm`);
  fs.renameSync(await video.path(), to);
  console.log(to);
}

const { ctx: setupCtx, page: setupPage } = await setup();
const state = await setupCtx.storageState();

if (clip === "peek") {
  const ctx = await browser.newContext({ baseURL: BASE, viewport: VIEWPORT, storageState: state });
  await ctx.addInitScript(tidy);
  const page = await ctx.newPage();
  await page.goto("/alerts");
  await page.screenshot({ path: path.join(outDir, "peek.png") });
  console.log(path.join(outDir, "peek.png"));
}

if (clip === "replaced") {
  // A newer proposal replaces an older one for the same existing alert. A
  // new alert has nothing to be the same as, so this clip changes one.
  await addAlert(setupPage, "Tell me if any holding moves more than 8% in a day");

  const ctx = await recorder(state);
  const page = await ctx.newPage();
  await page.goto("/alerts");
  await page.evaluate(() => window.scrollTo(0, 99)); // as part one: the page title at the top
  await park(page, 820, 260);
  await page.waitForTimeout(600);

  await say(page, "Make my daily move alert 7% instead");
  const cards = chat(page).locator("[data-proposal]");
  await cards.first().waitFor({ timeout: 60_000 });
  await page.waitForTimeout(1500);

  await say(page, "Actually, make it 6%");
  await cards.nth(1).waitFor({ timeout: 60_000 });
  await cards.first().filter({ hasText: /Replaced/i }).waitFor({ timeout: 10_000 });
  await page.waitForTimeout(800);
  await glide(page, cards.first());
  await page.waitForTimeout(1500);

  await glideClick(page, cards.nth(1).getByRole("button", { name: /Confirm/ }));
  await page.waitForTimeout(800);
  await glide(page, page.locator("#alerts tr[data-alert-rule]").first());
  await page.waitForTimeout(2000);
  await finish(ctx, page, "replaced");
}

if (clip === "why") {
  // Off camera: an alert on news about the demo's ASML, and one sent alert
  // for it, with an invented reason of the kind triage writes from an
  // article.
  const ruleID = await addAlert(setupPage, "Tell me about important news on ASML");
  const r = await setupPage.request.post("/dev/alerts/sent", {
    data: {
      rule_id: ruleID, position_uic: 53002, score: 8, hours_ago: 20,
      justification: "ASML lowered its sales outlook for next year this morning, citing weaker orders. It is the largest holding, so the news may be worth acting on.",
    },
  });
  if (r.status() !== 204) throw new Error(`sent alert: ${r.status()}`);

  const ctx = await recorder(state);
  const page = await ctx.newPage();
  await page.goto("/alerts");
  await page.evaluate(() => window.scrollTo(0, 99)); // as part one: the page title at the top
  await park(page, 820, 260);
  await page.waitForTimeout(600);

  await say(page, "Why did I get the alert about ASML yesterday?");
  const card = chat(page).locator("[data-alert-reason]");
  await card.waitFor({ timeout: 60_000 });
  await page.waitForTimeout(800);
  await glide(page, card.locator("blockquote"));
  await page.waitForTimeout(3000);
  await finish(ctx, page, "why");
}

await setupCtx.close();
await browser.close();
