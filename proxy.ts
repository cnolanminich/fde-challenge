import type { NextRequest } from 'next/server'
import { NextResponse } from 'next/server'

const VARIANTS = ['a', 'b', 'c'] as const
const COOKIE = 'variant'
const ONE_YEAR = 60 * 60 * 24 * 365

// Assign a sticky variant on first visit, then rewrite `/` to the matching
// prebuilt static page. No rendering happens here — we only pick which static
// HTML the CDN serves, so the instant-static performance is preserved.
export function proxy(req: NextRequest) {
  const existing = req.cookies.get(COOKIE)?.value
  const variant = (VARIANTS as readonly string[]).includes(existing ?? '')
    ? existing!
    : VARIANTS[Math.floor(Math.random() * VARIANTS.length)]

  const url = req.nextUrl.clone()
  url.pathname = `/${variant}`
  const res = NextResponse.rewrite(url)

  // Persist the assignment so repeat visitors see the same variant.
  if (existing !== variant) {
    res.cookies.set(COOKIE, variant, { path: '/', maxAge: ONE_YEAR })
  }

  return res
}

// Only run on the storefront root; static assets and other routes are untouched.
// (Next.js 16 renamed the `middleware` convention to `proxy`.)
export const config = {
  matcher: '/',
}
