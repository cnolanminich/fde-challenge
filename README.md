# kw — Vercel Professional Services Challenge

Welcome. This is a minimal storefront our customer recently handed off to the Professional Services team. The codebase is intentionally tiny — focus on the three issues below.

## Getting Started

```bash
pnpm install
pnpm dev
```

Open http://localhost:3000.

## Python version

A Python-first implementation lives in [`python_app/`](python_app/README.md).
It preserves the storefront, sticky copy experiment, and AI try-on flow while
documenting where Python simplifies the app and where browser/platform features
still make a small amount of JavaScript necessary.

## What the customer needs

### 1. The page is slow

Our customer launched this storefront yesterday. Analytics show the product grid takes up to 3 seconds to appear. The customer told us the catalog never changes, so this page should be static and feel instant. Find the cause and fix it.

**Answer** Remove the `export const dynamic = 'force-dynamic'` from the page.tsx.


### 2. A/B title experiments

Marketing wants to A/B test product copy. Each product in `public/data.json` already carries four title variants (`default`, `a`, `b`, `c`). Roll out personalization so each visitor sees one variant consistently on repeat visits — without losing the speed gains from #1.

**Answer** I added a mioddleware that routes to one of 3 variant pages (all prerenderd and static HTML). I considered using Cache Components, and probably would if there were a larger number of variants (or more complexity in the variants). For this use case that felt too heavy for the benefit. It also would not be truly instant rendering.

### 3. Try it on with AI

Some shoppers asked to see how our gear looks on them. Add an upload button to the grid. After a shopper uploads a photo (you can use `public/dom.jpeg` for testing), regenerate each product image so it's worn by the uploaded person.

Use AI SDK + Vercel AI Gateway with the `google/gemini-2.5-flash-image-preview` image model. We'll provide an `AI_GATEWAY_API_KEY` at the interview.


** Answer ** Used 'use client' in the `tryon-grid.tsx` because I didn't want to change the static site behavior attained in 1. I used the keychain for local development to avoid saving any credentials in `.env` files, and it is set up to fallback to the Vercel AI Gateway connection via OIDC token when deployed to production. I put in rate limiters at the edge (to prevent external attackers) and internally (to prevent overusing the service). I added an error message in the page if a HEIC image was uploaded (previously was a silent failure). Tested both locally and deployed to [vercel](https://fde-challenge.playground-vercel.tools/).
