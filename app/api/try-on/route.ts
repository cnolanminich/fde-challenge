import type { NextRequest } from 'next/server'
import { checkRateLimit } from '@vercel/firewall'
import { generateText } from 'ai'
import { NextResponse } from 'next/server'
import data from '@/public/data.json'

// Image generation needs Node APIs and time; keep it off the Edge runtime.
export const runtime = 'nodejs'
export const maxDuration = 60

// Client downsizes before upload; this is just a hard safety cap.
const MAX_UPLOAD_BYTES = 8 * 1024 * 1024

function clientKey(req: NextRequest): string {
  const fwd = req.headers.get('x-forwarded-for')?.split(',')[0]?.trim()
  return fwd || req.headers.get('x-real-ip') || 'anonymous'
}

// Durable, platform-backed rate limiting via Vercel WAF. Enforced on Vercel
// against the "try-on" rule configured in the Firewall dashboard; keyed per
// client IP. Off-Vercel (local dev) or if the SDK errors, it fails open so
// development isn't blocked — pair it with an edge WAF rule on /api/try-on for
// first-line, pre-compute protection of this expensive endpoint.
async function isRateLimited(request: NextRequest): Promise<boolean> {
  try {
    const { rateLimited } = await checkRateLimit('try-on', {
      request,
      rateLimitKey: clientKey(request),
    })
    return rateLimited
  }
  catch {
    return false
  }
}

async function bytesFrom(res: Response): Promise<Uint8Array> {
  return new Uint8Array(await res.arrayBuffer())
}

export async function POST(request: NextRequest) {
  // Abuse guard: stop the expensive image model from being spammed.
  if (await isRateLimited(request)) {
    console.warn(`[try-on] rate limited: ${clientKey(request)}`)
    return NextResponse.json(
      { error: 'Too many requests. Please wait a moment and try again.' },
      { status: 429 },
    )
  }

  let form: FormData
  try {
    form = await request.formData()
  }
  catch {
    return NextResponse.json({ error: 'Expected multipart/form-data.' }, { status: 400 })
  }

  const productId = form.get('productId')
  if (typeof productId !== 'string') {
    return NextResponse.json({ error: 'Missing productId.' }, { status: 400 })
  }

  const product = data.products.find(p => p.id === productId)
  if (!product) {
    return NextResponse.json({ error: 'Unknown product.' }, { status: 400 })
  }

  // Person photo: an uploaded file, or the bundled sample (public/dom.jpeg) for testing.
  let personBytes: Uint8Array
  let personType = 'image/jpeg'
  const photo = form.get('photo')

  if (photo && typeof photo === 'object' && 'arrayBuffer' in photo) {
    const file = photo as File
    if (!file.type.startsWith('image/')) {
      return NextResponse.json({ error: 'Uploaded file must be an image.' }, { status: 400 })
    }
    if (file.size > MAX_UPLOAD_BYTES) {
      return NextResponse.json({ error: 'Image is too large.' }, { status: 413 })
    }
    personBytes = new Uint8Array(await file.arrayBuffer())
    personType = file.type
  }
  else if (form.get('sample') === '1') {
    const res = await fetch(new URL('/dom.jpeg', request.url))
    if (!res.ok) {
      return NextResponse.json({ error: 'Sample photo unavailable.' }, { status: 500 })
    }
    personBytes = await bytesFrom(res)
  }
  else {
    return NextResponse.json({ error: 'No photo provided.' }, { status: 400 })
  }

  // The product image is a static asset. Fetch it via the request origin so this
  // works identically in local dev and on Vercel (no fs assumptions).
  const productRes = await fetch(new URL(product.image, request.url))
  if (!productRes.ok) {
    return NextResponse.json({ error: 'Product image unavailable.' }, { status: 500 })
  }
  const productType = productRes.headers.get('content-type') ?? 'image/jpeg'
  const productBytes = await bytesFrom(productRes)

  const prompt = [
    'You are given two images.',
    'Image 1 is a photo of a person. Image 2 is a clothing or accessory product.',
    `Generate one photorealistic image of the same person from image 1 wearing the "${product.title.default}" shown in image 2.`,
    'Keep the person\'s face, hair, body and pose unchanged.',
    'Reproduce the product\'s exact color, material, pattern and any logos faithfully.',
    'Use natural lighting and a clean, uncluttered background. Return only the image.',
  ].join(' ')

  // Image-preview models are non-deterministic: a call can occasionally return
  // text (or no image) instead of an image, and concurrent calls can be briefly
  // rate-limited. Each product is its own request, so retry here to make it far
  // more likely that *every* card produces an image, not just some.
  const MAX_ATTEMPTS = 3
  let lastError = 'Image generation failed.'

  for (let attempt = 1; attempt <= MAX_ATTEMPTS; attempt++) {
    try {
      const result = await generateText({
        // Routed through the Vercel AI Gateway (default provider). Auth comes from
        // AI_GATEWAY_API_KEY or, on Vercel, the automatic VERCEL_OIDC_TOKEN — never
        // exposed to the client.
        model: 'google/gemini-2.5-flash-image-preview',
        providerOptions: {
          // Force image output from the Gemini image model.
          google: { responseModalities: ['IMAGE'] },
        },
        messages: [
          {
            role: 'user',
            content: [
              { type: 'text', text: prompt },
              { type: 'image', image: personBytes, mediaType: personType },
              { type: 'image', image: productBytes, mediaType: productType },
            ],
          },
        ],
      })

      const image = result.files.find(f => f.mediaType?.startsWith('image/'))
      if (image) {
        return NextResponse.json({ image: `data:${image.mediaType};base64,${image.base64}` })
      }
      // No image this time — retry.
      lastError = 'The model did not return an image.'
    }
    catch (err) {
      lastError = err instanceof Error ? err.message : 'Image generation failed.'
      console.error(`try-on generation attempt ${attempt}/${MAX_ATTEMPTS} failed for ${product.id}:`, err)
    }

    if (attempt < MAX_ATTEMPTS) {
      // Backoff with a touch of jitter to de-sync the four concurrent requests.
      await new Promise(resolve => setTimeout(resolve, attempt * 400 + Math.random() * 300))
    }
  }

  return NextResponse.json({ error: lastError }, { status: 502 })
}
