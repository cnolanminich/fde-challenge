# kw — Python version

This is a Python-first port of the storefront. FastAPI owns routing, sticky
experiment assignment, validation, rate limiting, and AI SDK calls through
Vercel AI Gateway. Jinja
renders the three catalog variants once when the process starts. The only
JavaScript is the browser interaction layer in `static/try-on.js`.

## Run locally

Python 3.12 or newer is required by the AI SDK for Python. `uv sync` installs
and selects a compatible interpreter when necessary.

```bash
cd python_app
uv sync
uv run uvicorn app:app --reload
```

Open http://127.0.0.1:8000. The catalog and A/B experiment work without an AI
credential. On macOS, startup automatically reads the same
`AI_GATEWAY_API_KEY` item used by the Next.js app from Keychain. Add it once
with:

```bash
security add-generic-password -a "$USER" -s AI_GATEWAY_API_KEY -w
```

An existing `AI_GATEWAY_API_KEY` environment variable takes precedence. On
Vercel, OIDC is used automatically and Keychain access is skipped.
`AI_IMAGE_MODEL` can override the default
`google/gemini-3.1-flash-image-preview` model.

Browser-facing images live in `public/` and are served by Vercel's CDN. The
catalog and the copies of product images needed by the AI endpoint live in
`resources/`, which remains inside the Python Function bundle. `vercel.json`
keeps the app's `/images/*` URLs consistent with the local FastAPI mount.

Run the tests with:

```bash
uv run pytest
```

Run the full local quality gate with:

```bash
uv run ruff format --check .
uv run ruff check .
uv run ty check
uv run pytest
```

## What became easier in Python

- The catalog is ordinary JSON validated into immutable Pydantic models. Its
  three HTML variants are explicit cached strings rather than framework
  rendering modes and build-time route APIs.
- Multipart validation and the AI workflow read top-to-bottom in one async
  endpoint. There is no server/client component boundary to reason about.
- Concurrency control, retry backoff, and the local sliding-window limiter use
  small standard `asyncio` building blocks.
- AI SDK for Python provides typed multimodal messages, Gateway routing,
  normalized file output, provider errors, observability tags, and user
  attribution without hand-building an HTTP payload.

## What became harder in Python

- Python cannot make the interactive upload experience work in the browser.
  Canvas resizing, Web Crypto hashing, concurrent fetches, and per-card updates
  still require a small, focused vanilla JavaScript module.
- Next.js can prerender variants and serve them directly from Vercel's CDN while
  edge middleware rewrites the root request. FastAPI caches the rendered HTML in
  memory, but `/` still invokes Python and can pay a serverless cold start. The
  explicit `/a`, `/b`, and `/c` responses are CDN-cacheable.
- `next/image` supplies an image optimization pipeline automatically. This port
  uses correctly sized source images, responsive CSS, dimensions, native lazy
  loading, and fetch priority, but not dynamic resizing or format negotiation.
- AI SDK for Python is young and requires Python 3.12+, which is a narrower
  runtime choice than FastAPI itself. Its image result arrives as a normalized
  `FileEvent`, but the app still converts that file into a browser data URL.
- The Vercel Firewall SDK used by the Next.js endpoint has no equivalent in this
  Python process. The included limiter is useful locally but not durable across
  serverless instances; production must also configure a WAF/shared limiter on
  `/api/try-on`.

## Why the remaining JavaScript is necessary

`static/try-on.js` is limited to capabilities that must execute beside the user:
file selection, image decoding and downsizing before upload, SHA-256 session
caching, a two-request worker pool, and accessible incremental UI state. Moving
those jobs into Python would increase upload size and server cost, remove
instant per-card feedback, and still require browser code to display results.
