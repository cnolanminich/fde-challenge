// Browser-only code: image decoding/canvas resizing, Web Crypto, file picking,
// and incremental DOM updates have no useful Python equivalent on the server.
const MAX_DIMENSION = 768
const CONCURRENCY = 2

const input = document.querySelector('#photo-input')
const upload = document.querySelector('.upload-button')
const uploadLabel = document.querySelector('#upload-label')
const sampleButton = document.querySelector('#sample-button')
const resetButton = document.querySelector('#reset-button')
const notice = document.querySelector('#notice')
const cards = [...document.querySelectorAll('.product-card')]
const originalImages = new Map(cards.map(card => {
  const image = card.querySelector('.product-image')
  return [card.dataset.productId, { src: image.src, alt: image.alt }]
}))
const cache = new Map()

async function downscale(blob) {
  const bitmap = await createImageBitmap(blob)
  const scale = Math.min(1, MAX_DIMENSION / Math.max(bitmap.width, bitmap.height))
  const canvas = document.createElement('canvas')
  canvas.width = Math.round(bitmap.width * scale)
  canvas.height = Math.round(bitmap.height * scale)
  const context = canvas.getContext('2d')
  if (!context) throw new Error('Could not process image')
  context.drawImage(bitmap, 0, 0, canvas.width, canvas.height)
  bitmap.close()
  return new Promise((resolve, reject) => canvas.toBlob(
    value => value ? resolve(value) : reject(new Error('Could not process image')),
    'image/jpeg',
    0.85,
  ))
}

async function hashBlob(blob) {
  const digest = await crypto.subtle.digest('SHA-256', await blob.arrayBuffer())
  return [...new Uint8Array(digest)].map(byte => byte.toString(16).padStart(2, '0')).join('')
}

async function mapWithConcurrency(items, limit, task) {
  let cursor = 0
  async function worker() {
    while (cursor < items.length) {
      const item = items[cursor++]
      await task(item)
    }
  }
  await Promise.all(Array.from({ length: Math.min(limit, items.length) }, worker))
}

function statusFor(card, kind, message = '') {
  const status = card.querySelector('.card-status')
  status.className = `card-status ${kind}`
  status.textContent = message
  status.hidden = !kind
}

function setBusy(busy) {
  input.disabled = busy
  sampleButton.disabled = busy
  resetButton.disabled = busy
  upload.setAttribute('aria-disabled', String(busy))
  uploadLabel.textContent = busy ? 'Working…' : 'Try it on'
}

function showNotice(message = '') {
  notice.textContent = message
  notice.hidden = !message
}

async function runTryOn(photo) {
  setBusy(true)
  resetButton.hidden = false
  let photoHash = ''
  try { photoHash = await hashBlob(photo) } catch { /* caching is best-effort */ }
  cards.forEach(card => statusFor(card, 'loading', 'Generating…'))

  await mapWithConcurrency(cards, CONCURRENCY, async card => {
    const productId = card.dataset.productId
    const cacheKey = `${photoHash}:${productId}`
    const image = card.querySelector('.product-image')
    try {
      let generated = photoHash ? cache.get(cacheKey) : undefined
      if (!generated) {
        const form = new FormData()
        form.set('productId', productId)
        form.set('photo', photo, 'photo.jpg')
        const response = await fetch('/api/try-on', { method: 'POST', body: form })
        const payload = await response.json().catch(() => ({}))
        if (!response.ok) throw new Error(`(${response.status}) ${payload.error || 'Generation failed'}`)
        generated = payload.image
        if (photoHash) cache.set(cacheKey, generated)
      }
      image.src = generated
      image.alt = `${originalImages.get(productId).alt} worn by the uploaded person`
      statusFor(card, '')
    } catch (error) {
      console.error(`[try-on] ${productId}:`, error)
      statusFor(card, 'error', error instanceof Error ? error.message : 'Failed')
    }
  })
  setBusy(false)
}

async function usePhoto(blob) {
  showNotice()
  try {
    await runTryOn(await downscale(blob))
  } catch (error) {
    console.error('[try-on] could not read image:', error)
    showNotice('Couldn’t read that image. Please try a JPEG or PNG — HEIC and some formats aren’t supported by this browser.')
    setBusy(false)
  }
}

input.addEventListener('change', () => {
  if (input.files?.[0]) usePhoto(input.files[0])
})

sampleButton.addEventListener('click', async () => {
  try {
    const response = await fetch('/images/dom.jpeg')
    if (!response.ok) throw new Error('Sample unavailable')
    await usePhoto(await response.blob())
  } catch (error) {
    console.error('[try-on] sample failed:', error)
    showNotice('Could not load the sample photo.')
  }
})

resetButton.addEventListener('click', () => {
  cards.forEach(card => {
    const productId = card.dataset.productId
    const original = originalImages.get(productId)
    const image = card.querySelector('.product-image')
    image.src = original.src
    image.alt = original.alt
    statusFor(card, '')
  })
  input.value = ''
  resetButton.hidden = true
  showNotice()
})
