import type { Variant } from './tryon-grid'
import { getProducts } from '@/lib/api'
import { notFound } from 'next/navigation'
import { TryOnGrid } from './tryon-grid'

const VARIANTS = ['a', 'b', 'c'] as const

// Prerender one static page per variant at build time.
export function generateStaticParams() {
  return VARIANTS.map(variant => ({ variant }))
}

// Only a/b/c are valid; anything else 404s (keeps every response static).
export const dynamicParams = false

export default async function Home({
  params,
}: {
  params: Promise<{ variant: string }>
}) {
  const { variant } = await params
  if (!(VARIANTS as readonly string[]).includes(variant)) {
    notFound()
  }

  // Runs at build time (per variant); the resulting HTML is fully static.
  const products = await getProducts()

  return <TryOnGrid products={products} variant={variant as Variant} />
}
