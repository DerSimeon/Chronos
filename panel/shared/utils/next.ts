/** Where to go after sign-in: a path on this panel only (no `//host` or `/\host` open redirect), else `/`. */
export function safeNext(v: unknown): string {
  return typeof v === 'string' && v.startsWith('/') && !v.startsWith('//') && !v.startsWith('/\\') && v.length < 4000 ? v : '/'
}
