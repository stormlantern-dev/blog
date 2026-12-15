---
name: blog-post
description: Write, illustrate and publish a post on blog.stormlantern.nl, from outline to live page. Use when drafting or revising a post in src/content/posts, making its diagrams or cover, splitting it into a series, or publishing it.
---

# Writing a post for this blog

The mechanics (file naming, frontmatter schema, diagrams, scheduled publishing)
are in `README.md`. Read it first. This skill is the part the README does not
cover: how a post gets from idea to live page without embarrassing anyone, and
the mistakes that were already made once.

## This repository is public

Pushing a branch is publishing it, before any merge. So:

- Draft on a local branch (`post/<slug>`; `draft/…` clashes with an existing
  branch). Commit per section so each rewrite can be compared.
- Ask before every push, and again before every merge. Approval for one is not
  approval for the next.
- Scheduling is not embargo (see README): a merged future-dated post is
  readable on GitHub at once.

## Work in this order

1. **Outline first, prose later.** Propose an outline and let the author react
   before writing prose. Then write one section at a time, on request, and
   summarise what each section does when you hand it over.
2. **Read the outline as an outsider before showing it.** The first outline for
   the homelab post "read like someone with intimate knowledge talking to
   themselves": issue numbers, file names and abbreviations a reader has never
   seen. If a sentence only makes sense to someone who has read the source
   repository, rewrite it.
3. **Prose rules**, which also go in a comment at the top of the draft while it
   is being written:
   - State who the reader is and what they do *not* know. Explain every term
     the first time, in one plain sentence, or do not use it.
   - No issue numbers, internal file names or resource names. Name things by
     their role ("the workflow that builds the image").
   - Code only where a reader could reuse it, trimmed, with placeholders like
     `<your registry's host>`.
   - For every mechanism: what proves what to whom, and what happens when that
     proof is missing. The failure case is what makes it believable.
   - Stay vendor-neutral when the idea is the subject. Name the author's vendor
     once, next to its equivalents, and mark provider-specific syntax as one
     example of many.
4. **Decide on a visual for every section, and say what you decided.** Before
   writing a section, ask whether a diagram, table, screenshot or recording
   would carry information the reader needs; see "Visuals" below. When you
   hand the section over, name the decision, including "none, because …". A
   section-by-section table of proposals is a good way to put it to the
   author once the outline stands.
5. **Review each section adversarially for its audience before handing it
   over.** The writer cannot see the gaps: the section on wasm memory in the
   WALI post read fine to its writer, and an outside read found fifteen places
   where the intended reader would stall. Give a subagent the whole draft and
   a concrete reader ("a senior backend engineer who knows what a syscall and
   mmap are, but has never worked on wasm or a kernel"), not your own
   conclusions, and ask it for:
   - terms used before, or without, a one-sentence explanation;
   - a "so" or "because" whose middle step is missing;
   - claims the reader would doubt, or would ask "so what happens then?";
   - things referred to as known ("as shown earlier") that the text never
     actually established;
   - sentences that over-explain or that the reader does not need.

   Then check each finding against the source before acting on it. The review
   is also a claim check: in that section it exposed one explanation that
   explained nothing ("because of a memory limit") and one engine-specific
   behaviour stated as if it were general.

## Claims

- **Check vendor claims against primary documentation** (the vendor's docs,
  release notes, the source code of the tool) before they go in, and keep the
  links. Two claims in the homelab draft were wrong until checked.
- **Check claims about the author's own setup against the setup itself**: the
  config, the scripts, the issue where it was verified. "Rehearsed", "tested"
  and "verified" need evidence. If you cannot find it, write "should", or say
  it has not been tried.
- **Do not generalise past what was shown.** Two corrections from the author
  on one sentence: a plugin written for self-run clusters pulling from Google's
  registry is not needed "on Google" (GKE has its own), and the official AWS and
  Azure plugins do not "just work" from a home cluster (those clouds need a
  publicly reachable issuer first). When saying where something applies, say
  exactly where, and what else it needs there.

## Visuals

Readers look at images that carry information and skip the ones that only
decorate ([NN/g](https://www.nngroup.com/articles/photos-as-web-content/)).
Google's documentation style guide puts it as "Use images only when they
provide useful visual explanations of information"
([source](https://developers.google.com/style/images)). So the question per
section is not "would a picture be nice" but "what would the reader see that
the text cannot show as well".

Pick the form by what it has to show:

| It has to show | Use |
|---|---|
| Steps over time, who talks to whom | D2 `sequence_diagram` |
| Parts and how they connect, a pipeline | D2 diagram, few boxes |
| A comparison of options or properties | A table (text, not an image) |
| How a UI behaves over a few seconds | A short screen recording (see below) |
| One UI state | A cropped screenshot |
| Atmosphere | The cover only, never mid-post |

Do not:

- use images of text, code or terminal output: use the text itself;
- chart numbers from studies with different methods side by side, which
  suggests a comparison the data cannot make;
- refer to a visual by position ("the diagram above").

Every visual:

- is introduced by a complete sentence;
- has a caption that is a complete sentence;
- has a text alternative: a short `aria-label` or `alt` (around 155
  characters or less), and for a diagram, a longer description of what it
  shows in the caption or the surrounding text
  ([W3C](https://www.w3.org/WAI/tutorials/images/complex/));
- adds nothing the text does not also say: anything new goes in the text too.

## Diagrams

D2, pre-rendered to SVG (README). What worked and what did not:

- Flows read best as `shape: sequence_diagram` with numbered messages.
  Architecture overviews: `direction: down`, few containers.
- The dagre layout ignores per-container `direction`; ELK and grids with edges
  rendered badly. Change the diagram, not the engine.
- Size: render, then check the SVG's width and height. Aim for roughly
  550–760 px wide and under ~800 px tall; split labels over lines with `\n`.
- The `<figure class="d2-diagram">` block must not contain blank lines, or
  markdown breaks it apart. Write a real `aria-label` describing the content
  and set `alt=""` on the `<img>`.
- The build inlines that `<img>` as the SVG itself, on the same panel as code
  blocks, and its colours are the design system's diagram roles. Do not pick
  colours in the `.d2` file; the recolouring replaces D2's colour slots, and a
  hand-picked hex would not follow dark mode. Check a new diagram in both
  themes in `astro dev`.

## Tables

- Use `<sl-table density="compact" stack>` around a plain HTML `<table>`, not
  a Markdown table: the site has no table styles of its own. `stack` turns each
  row into a card on a phone; give every `<td>` a `data-label` with its column
  name. Right-align numbers with `class="num"`.
- Keep the column count small and the headers short, and check the table at
  phone width as well as desktop.
- Captions and aria-labels are final text. Search for `DRAFT` before merging.

## Screen recordings

For a UI that does something over a few seconds, such as a chat answering
or a list updating:

- **Video, not GIF.** MP4 (H.264, `-movflags +faststart`, about CRF 26):
  roughly a tenth of the size of a GIF and sharper
  ([web.dev](https://web.dev/articles/replace-gifs-with-videos)). Check
  whether WebM is actually smaller before adding it as a second source.
- **Markup**, in a `<figure>` without blank lines:
  `<video data-autoplay controls loop muted playsinline preload="metadata"
  width=… height=… poster=… aria-label="…">` with an MP4 `<source>`, and a
  `<figcaption>` that says in words what happens.
- **Playback.** `PostLayout.astro` plays `video[data-autoplay]` only while it
  is in view, never under `prefers-reduced-motion`, and keeps a pause by the
  reader. The controls stay: moving content that starts by itself and lasts
  more than five seconds needs a way to pause it (WCAG 2.2.2, level A).
- **Content.** Record demo data, never the author's own: no real holdings,
  amounts, accounts or emails. Hide personal data with an opaque overlay, not
  a blur. Remove development-only chrome (environment banners, footers) for
  the recording only, without changing the app, and turn off spellcheck
  underlines.
- **Make it repeatable.** Script it with Playwright: sign in and set up off
  camera, type at a fixed pace, record at a fixed viewport, and keep the
  script so the clip can be re-recorded when the UI changes. A recording
  against a real language model differs per take; say so if it matters.
- **Show the pointer.** Playwright records without a mouse pointer, so a
  reader cannot see what was clicked. `record-cursor.mjs` next to this file
  draws an arrow and a ring on every click from real mouse events; add it
  with `addInitScript` and move with its `glide`/`glideClick` instead of
  `locator.click()`, which makes the pointer jump. Init scripts run on page
  loads only, not after `page.setContent()`.
- **Move after a navigation.** The recorder only captures a frame when the
  page repaints, so a clip can end on the page before a form submit even
  though the browser shows the new one. Wait for the new content, then move
  the pointer to it: that shows the reader the result and forces the frames.
- **Poster:** a late frame (JPEG), shown before playback and under reduced
  motion.

## Step-through animations

For a mechanism that happens in steps (a call stack growing, boxes handing
work to each other), a stepper beats a video: the reader moves on with
buttons and the current step loops. They live in `animations/` (Remotion):

- An animation is data: scenes of lanes and boxes for `board()` in
  `animations/src/board.tsx` (see `Startup.tsx`), or a hand-built component
  like `Signals.tsx`. Register it in `src/Root.tsx`, `web/anim.tsx` and
  `render.mjs`.
- `npm run build:web` builds one shared bundle, `public/anim/anim.js`;
  `npm run render` renders each figure's still, shown before the script runs
  and in feed readers. Both run in the dev container; `render.mjs` lists the
  system libraries the renderer needs.
- Markup: `<figure class="anim" data-anim="<name>">` with
  `<div data-anim-host><div class="anim-stage"><img …></div></div>` and a
  figcaption, and once per page
  `<script type="module" src="/anim/loader.js"></script>`.
- Colours follow the site theme. Below 520 px the figure switches to a tall
  layout; check phone width and dark mode, and that no label overflows its
  box. Reduced motion shows each step's end frame.

## Covers

- The layout shows covers at **16:9** with `object-fit: cover`. Generate 16:9
  directly, at least 1536 px wide. A square image cropped to 16:9 loses either
  the top or the bottom of the scene; ask the generator to *extend the canvas*
  sideways instead of cropping.
- Prompts that matched the existing covers are in `cover-prompts.md` next to
  this file.
- Before using an image: view it at full size, check the bottom-right corner
  for a generator watermark, and check what it actually shows. Generators
  reinterpret (a requested badge became a seedling).
- `coverAlt` describes the image as delivered, not the prompt.
- Store as `public/img/posts/<slug>/cover.png`. Covers also become the
  `og:image` link preview, so a post without one gets the site hero.

## Frontmatter traps

- A value containing `: ` breaks the YAML (`summary: … Part one: …`). Quote
  `title`, `summary` and `coverAlt` when in doubt.
- `draft: true` hides a post everywhere, **including `astro dev`**, so links to
  it 404 while proofreading. To proofread an unpublished post in place, give it
  a future date and `draft: false`: dev shows it, the production build does not.

## Series

- Split at a section boundary once the whole text exists, not before.
- Part 2 opens with a short recap of part 1 for readers who land on it first,
  and links back.
- Part 1 must not link to a part that is not live yet: it 404s. Name the date
  in plain text ("out on 26 October"), and add the link in a follow-up PR on
  that date. Put that PR in the author's task list; a scheduled agent job may
  not survive until then.
- Fix every "later in this post" and "the last section" when splitting.
- Posts on the same date list in file-name order (`byDateDesc` in
  `src/lib/posts.ts`).

## Before merging

- `npx astro build` passes. (Build to the default `dist/`: an `--outDir` on
  another filesystem fails with a rename error.) Check in `dist/` that every
  internal link in the post resolves to a built page.
- No outline comments (`<!--`) and no `DRAFT` left in the post; sources go in
  the PR description instead.
- If anything relies on the schedule, check that the Deploy workflow is still
  enabled. GitHub disables scheduled workflows after 60 days without activity,
  and it did on this repository:

  ```sh
  gh api repos/stormlantern-dev/blog/actions/workflows \
    --jq '.workflows[] | "\(.name) \(.state)"'
  ```

  `disabled_inactivity` means a merge deploys nothing and dated posts never
  appear. Re-enable with `gh workflow enable deploy.yml`, then
  `gh workflow run deploy.yml` (after asking).

## After merging

- Wait for the Deploy run **of the merge commit**, not the latest run in the
  list, which may be an old one.
- `curl` the live URLs (post, cover, diagrams) for 200, and the page head for
  `og:image`.
- Slack caches link previews (about half an hour) and site icons for longer.
  Re-sharing the same URL shows the old preview; appending `?` makes it fetch a
  new one.
