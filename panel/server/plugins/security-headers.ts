import { randomBytes } from 'node:crypto'

const https = (process.env.CHRONOS_PUBLIC_URL ?? '').startsWith('https://')

/**
 * Security headers on every response; a nonce-based CSP on rendered pages (Nuxt's inline payload
 * script gets the nonce, anything injected later does not run). Dev skips the CSP: Vite injects
 * its own inline scripts and HMR socket.
 */
export default defineNitroPlugin((nitro) => {
  nitro.hooks.hook('request', (event) => {
    setResponseHeaders(event, {
      'x-content-type-options': 'nosniff',
      'x-frame-options': 'DENY',
      'referrer-policy': 'same-origin',
      'cross-origin-opener-policy': 'same-origin',
      'permissions-policy': 'camera=(), microphone=(), geolocation=(), payment=(), usb=()',
      ...(https ? { 'strict-transport-security': 'max-age=31536000' } : {})
    })
  })

  if (import.meta.dev) return
  nitro.hooks.hook('render:html', (html, { event }) => {
    const nonce = randomBytes(16).toString('base64')
    const tag = (s: string) => s.replace(/<script(?=[\s>])/g, `<script nonce="${nonce}"`)
    for (const k of ['head', 'bodyPrepend', 'body', 'bodyAppend'] as const) html[k] = html[k].map(tag)
    setResponseHeader(event, 'content-security-policy', [
      `default-src 'self'`,
      `script-src 'self' 'nonce-${nonce}'`,
      // Vue style bindings and Nuxt UI's theme variables are inline styles.
      `style-src 'self' 'unsafe-inline'`,
      `img-src 'self' data: https://cdn.discordapp.com`,
      `font-src 'self' data:`,
      `connect-src 'self'`,
      `object-src 'none'`,
      `base-uri 'self'`,
      `form-action 'self' https://discord.com`,
      `frame-ancestors 'none'`
    ].join('; '))
  })
})
