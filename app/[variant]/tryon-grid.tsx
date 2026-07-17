'use client'

import type { Product } from '@/lib/api'
import Image from 'next/image'
import { useCallback, useRef, useState } from 'react'

export type Variant = 'a' | 'b' | 'c'

type CardState
  = | { status: 'idle' }
    | { status: 'loading' }
    | { status: 'done', url: string }
    | { status: 'error', message: string }

// Downscale before upload: smaller inputs mean faster uploads and lower model cost.
const MAX_DIMENSION = 768

// Generate at most this many products at once. Firing all four in parallel can
// make the image model/gateway drop one under load (typically the last card);
// a small pool lets every product get a slot while staying reasonably fast.
const CONCURRENCY = 2

async function downscale(input: Blob): Promise<Blob> {
  const bitmap = await createImageBitmap(input)
  const scale = Math.min(1, MAX_DIMENSION / Math.max(bitmap.width, bitmap.height))
  const width = Math.round(bitmap.width * scale)
  const height = Math.round(bitmap.height * scale)

  const canvas = document.createElement('canvas')
  canvas.width = width
  canvas.height = height
  const ctx = canvas.getContext('2d')
  if (!ctx)
    throw new Error('Could not process image')
  ctx.drawImage(bitmap, 0, 0, width, height)
  bitmap.close()

  return new Promise<Blob>((resolve, reject) => {
    canvas.toBlob(
      blob => (blob ? resolve(blob) : reject(new Error('Could not process image'))),
      'image/jpeg',
      0.85,
    )
  })
}

async function hashBlob(blob: Blob): Promise<string> {
  const digest = await crypto.subtle.digest('SHA-256', await blob.arrayBuffer())
  return [...new Uint8Array(digest)].map(b => b.toString(16).padStart(2, '0')).join('')
}

// Run `task` over every item, but with at most `limit` in flight at a time.
async function mapWithConcurrency<T>(
  items: T[],
  limit: number,
  task: (item: T) => Promise<void>,
): Promise<void> {
  let cursor = 0
  async function worker() {
    while (cursor < items.length) {
      const index = cursor++
      await task(items[index])
    }
  }
  await Promise.all(
    Array.from({ length: Math.min(limit, items.length) }, worker),
  )
}

export function TryOnGrid({
  products,
  variant,
}: {
  products: Product[]
  variant: Variant
}) {
  const [states, setStates] = useState<Record<string, CardState>>({})
  const [busy, setBusy] = useState(false)
  const [notice, setNotice] = useState<string | null>(null)
  const fileInputRef = useRef<HTMLInputElement>(null)

  // Content-addressed, session-scoped cache: sha256(photo) + productId -> data URL.
  // Trying several *different* people re-generates for each new photo, but the same
  // photo is never regenerated within the session.
  const cacheRef = useRef<Map<string, string>>(new Map())

  const runTryOn = useCallback(async (photo: Blob) => {
    setBusy(true)

    let photoHash = ''
    try {
      photoHash = await hashBlob(photo)
    }
    catch {
      // Hashing is best-effort; without it we simply skip the cache.
    }

    // Reset every card to a loading state, then let each resolve independently.
    setStates(Object.fromEntries(
      products.map(p => [p.id, { status: 'loading' } as CardState]),
    ))

    await mapWithConcurrency(products, CONCURRENCY, async (product) => {
      const cacheKey = `${photoHash}:${product.id}`
      const cached = photoHash ? cacheRef.current.get(cacheKey) : undefined
      if (cached) {
        setStates(s => ({ ...s, [product.id]: { status: 'done', url: cached } }))
        return
      }

      try {
        const form = new FormData()
        form.set('productId', product.id)
        form.set('photo', photo, 'photo.jpg')

        console.warn(`[try-on] ${product.id}: requesting…`)
        const res = await fetch('/api/try-on', { method: 'POST', body: form })
        const json = await res.json().catch(() => ({}))
        if (!res.ok)
          throw new Error(`(${res.status}) ${json.error ?? 'Generation failed'}`)

        if (photoHash)
          cacheRef.current.set(cacheKey, json.image)
        console.warn(`[try-on] ${product.id}: done`)
        setStates(s => ({ ...s, [product.id]: { status: 'done', url: json.image } }))
      }
      catch (err) {
        const message = err instanceof Error ? err.message : 'Failed'
        console.error(`[try-on] ${product.id}: failed —`, message)
        setStates(s => ({
          ...s,
          [product.id]: { status: 'error', message },
        }))
      }
    })

    setBusy(false)
  }, [products])

  const onFile = useCallback(async (file: File | undefined) => {
    if (!file)
      return
    setNotice(null)
    console.warn(
      `[try-on] selected: type=${file.type || 'unknown'} size=${(file.size / 1024 / 1024).toFixed(1)}MB`,
    )
    try {
      await runTryOn(await downscale(file))
    }
    catch (err) {
      console.error('[try-on] could not read image:', err)
      setNotice(
        'Couldn’t read that image. Please try a JPEG or PNG — HEIC (iPhone) and some formats aren’t supported by the browser.',
      )
    }
  }, [runTryOn])

  const useSample = useCallback(async () => {
    setNotice(null)
    try {
      const res = await fetch('/dom.jpeg')
      await runTryOn(await downscale(await res.blob()))
    }
    catch (err) {
      console.error('[try-on] sample failed:', err)
      setNotice('Could not load the sample photo.')
    }
  }, [runTryOn])

  const reset = useCallback(() => {
    setStates({})
    setNotice(null)
    if (fileInputRef.current)
      fileInputRef.current.value = ''
  }, [])

  const hasResults = Object.keys(states).length > 0

  return (
    <section>
      <div className="mb-12 flex flex-wrap items-center justify-between gap-4">
        <h2 className="text-balance text-3xl font-medium tracking-tight sm:text-4xl">
          New Arrivals
        </h2>

        <div className="flex items-center gap-4">
          <label
            className={`cursor-pointer rounded-full border border-zinc-300 px-4 py-2 text-sm font-medium transition hover:bg-zinc-100 dark:border-zinc-700 dark:hover:bg-zinc-900 ${
              busy ? 'pointer-events-none opacity-50' : ''
            }`}
          >
            {busy ? 'Working…' : 'Try it on'}
            <input
              ref={fileInputRef}
              type="file"
              accept="image/*"
              className="sr-only"
              disabled={busy}
              onChange={e => onFile(e.target.files?.[0])}
            />
          </label>

          <button
            type="button"
            onClick={useSample}
            disabled={busy}
            className="text-sm text-zinc-500 underline underline-offset-4 transition hover:text-zinc-900 disabled:opacity-50 dark:hover:text-zinc-100"
          >
            Use sample
          </button>

          {hasResults && (
            <button
              type="button"
              onClick={reset}
              disabled={busy}
              className="text-sm text-zinc-500 underline underline-offset-4 transition hover:text-zinc-900 disabled:opacity-50 dark:hover:text-zinc-100"
            >
              Reset
            </button>
          )}
        </div>
      </div>

      {notice && (
        <p className="mb-8 text-sm text-red-600 dark:text-red-400">{notice}</p>
      )}

      <ul className="grid grid-cols-1 gap-x-6 gap-y-10 sm:grid-cols-2 lg:grid-cols-4">
        {products.map((product, index) => {
          const title = product.title[variant]
          const state: CardState = states[product.id] ?? { status: 'idle' }

          return (
            <li key={product.id}>
              <div className="relative aspect-square overflow-hidden bg-zinc-100 dark:bg-zinc-900">
                {state.status === 'done'
                  ? (
                      // Generated result is a per-user, uncacheable runtime data URL,
                      // so a plain <img> is correct here (no next/image optimizer).
                      <img
                        src={state.url}
                        alt={`${title} worn by the uploaded person`}
                        className="h-full w-full object-cover"
                      />
                    )
                  : (
                      <Image
                        preload={index === 0}
                        src={product.image}
                        alt={title}
                        width={800}
                        height={800}
                        sizes="(min-width: 1024px) 25vw, (min-width: 640px) 50vw, 100vw"
                        className="h-full w-full object-cover"
                      />
                    )}

                {state.status === 'loading' && (
                  <div className="absolute inset-0 flex items-center justify-center bg-white/60 backdrop-blur-sm dark:bg-black/50">
                    <span className="animate-pulse text-xs uppercase tracking-widest text-zinc-600 dark:text-zinc-300">
                      Generating…
                    </span>
                  </div>
                )}

                {state.status === 'error' && (
                  <div className="absolute inset-0 flex items-center justify-center bg-white/85 p-4 text-center dark:bg-black/70">
                    <span className="text-xs text-red-600 dark:text-red-400">
                      {state.message}
                    </span>
                  </div>
                )}
              </div>

              <div className="mt-4 flex items-baseline justify-between gap-4">
                <h3 className="min-w-0 truncate text-sm font-medium">{title}</h3>
                <p className="text-sm tabular-nums text-zinc-600 dark:text-zinc-400">
                  $
                  {product.price}
                </p>
              </div>
            </li>
          )
        })}
      </ul>
    </section>
  )
}
