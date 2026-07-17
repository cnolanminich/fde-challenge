/**
 * Next.js runs `register()` once when the server process starts. It is invoked
 * in every runtime (Node and Edge), so we keep this file free of Node built-ins
 * and defer the actual work to a Node-only module, imported lazily and only when
 * running under the Node.js runtime. This keeps `node:child_process` etc. out of
 * the Edge bundle used by proxy.ts.
 */
export async function register() {
  // Use the global `process` (not node:process) to keep this file free of Node
  // built-ins, so the Edge bundle used by proxy.ts stays clean.
  // eslint-disable-next-line node/prefer-global/process
  if (process.env.NEXT_RUNTIME !== 'nodejs')
    return

  const { loadGatewayKeyFromKeychain } = await import('./instrumentation-node')
  await loadGatewayKeyFromKeychain()
}
