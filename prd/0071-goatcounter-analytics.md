# Cookieless page counts with GoatCounter, and a privacy page

- **Status:** Proposed
- **Date:** 2026-12-02
- **Tracking issue:** #71, which holds the test plan and the verification record

## Summary

There is no way to tell whether anyone reads the blog. This adds hosted
GoatCounter, an open-source counter that sets no cookies and stores no IP
addresses, and a privacy page linked from every footer. It revises the
"no analytics, on purpose" line in PRD 0057: the point of that line was no
surveillance and no consent banner, and this keeps both.

## Goals

- **G1.** Know which posts are read, roughly how often, and where readers
  come from.
- **G2.** No consent banner: nothing stored in the reader's browser, no
  identifiers kept.
- **G3.** Readers who signal they do not want tracking (Do Not Track, Global
  Privacy Control) are not counted, and their browser makes no request to
  the counter.
- **G4.** The privacy page tells the truth about every third party and every
  storage key the site uses.

## Non-goals

- **Scroll depth, read-through or event tracking.** Page views only.
- **Self-hosting GoatCounter.** Possible later; hosted is free for a
  personal site and needs no infrastructure.
- **A consent banner.** Not needed for G1 under G2; if it ever is, the
  design is wrong.
- **Counting RSS readers.** Feed readers fetch without running scripts.

## Constraints and evidence

- GoatCounter's documentation states: no cookies or browser storage for
  visitors; IP and full user agent are not stored; a site+IP+user-agent
  combination is held in memory up to 8 hours to recognise returning
  visitors. Under the Dutch Telecommunicatiewet (art. 11.7a) consent is
  needed for storing or reading information on the device; this does
  neither. The GDPR still applies to the transient IP processing, hence
  the privacy page and a stated legitimate interest.
- `count.js` skips localhost and private addresses by default; the script
  is only rendered in production builds.
- The site already sends data to third parties: giscus/GitHub (comments,
  lazy-loaded) and GitHub Pages (hosting). The privacy page covers them too.

## What was ruled out

- **Plausible / Fathom.** Comparable privacy, but paid.
- **Cloudflare Web Analytics.** Free and cookieless, but adds a large
  third party for little gain over GoatCounter.
- **Google Analytics.** Cookies, consent banner, data transfer to the US.
- **Search Console only.** Useful alongside, but sees search traffic only.

## Requirements

| # | Requirement | Fit criterion |
|---|---|---|
| R1 | Page views are counted on the live site. | A visit shows in the dashboard with path and referrer. |
| R2 | Nothing stored in the visitor's browser by the counter. | Fresh profile: no cookie or storage key from GoatCounter. |
| R3 | DNT and GPC are honoured. | With either on, no request to `gc.zgo.at` or `*.goatcounter.com`. |
| R4 | No counts from development or previews. | `astro dev` renders no counter; localhost is skipped. |
| R5 | Blocking the counter breaks nothing. | With it blocked, no console errors from site code. |
| R6 | Privacy page is linked and accurate. | `/privacy/` linked in every footer; lists GoatCounter, giscus, GitHub Pages, `sl-theme`, `sl-storm-paused`. |
| R7 | Cheap. | One async script and one count request per page view; CLS 0. |
