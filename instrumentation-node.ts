import { execFile } from 'node:child_process'
import os from 'node:os'
import process from 'node:process'
import { promisify } from 'node:util'

const run = promisify(execFile)

/**
 * Loads the AI Gateway key from the macOS Keychain in local development, keeping
 * the secret off disk (no .env file). Node-only; imported from instrumentation.ts
 * exclusively under the Node.js runtime.
 *
 * Precedence: if AI_GATEWAY_API_KEY is already provided by the platform (Vercel
 * project env, an OIDC token, or an exported shell var) we leave it untouched.
 * The Keychain lookup is a local-dev convenience and a no-op anywhere `security`
 * isn't available (Vercel, Linux CI).
 */
export async function loadGatewayKeyFromKeychain(): Promise<void> {
  if (process.env.AI_GATEWAY_API_KEY)
    return

  try {
    // execFile (not a shell string) passes args safely — no shell injection.
    const account = process.env.USER || os.userInfo().username
    const { stdout } = await run('security', [
      'find-generic-password',
      '-a',
      account,
      '-s',
      'AI_GATEWAY_API_KEY',
      '-w',
    ])

    const key = stdout.trim()
    if (key) {
      process.env.AI_GATEWAY_API_KEY = key
      // eslint-disable-next-line no-console -- one-time startup confirmation
      console.log('[instrumentation] Loaded AI_GATEWAY_API_KEY from Keychain')
    }
  }
  catch {
    console.warn(
      '[instrumentation] AI_GATEWAY_API_KEY not in Keychain and not set in env.\n'
      + '  Add it with: security add-generic-password -a "$USER" -s AI_GATEWAY_API_KEY -w',
    )
  }
}
