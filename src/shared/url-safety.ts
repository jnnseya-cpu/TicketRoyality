/**
 * One authority for "is this externally-supplied URL safe to put in an href/src?".
 *
 * The attack it closes: organiser- and user-supplied URLs (a livestream embed, an
 * organiser website, a sponsor link) are written to Firestore by the client SDK and
 * validated only by a client-side `z.string().url()` — which is backed by `new URL()`
 * and therefore ACCEPTS `javascript:`, `data:` and `vbscript:` schemes. Rendered into
 * `<iframe src>` or `<a href>`, a `javascript:` URL executes in the app's own origin and
 * can steal the viewer's Firebase session. Because the data is client-written, the only
 * reliable defence is at the render boundary, every time — never trust the stored string.
 *
 * `safeHttpUrl` returns the URL only when it parses AND its scheme is http/https; anything
 * else (a relative string, a bare word, or a dangerous scheme) returns null. Pure, no I/O,
 * lives in `shared` so both server render and any client use share one definition.
 */

const SAFE_PROTOCOLS = new Set(['http:', 'https:']);

/**
 * @returns the normalised absolute URL if it is a well-formed http(s) URL, else `null`.
 * Callers render a link/iframe only when this is non-null, and fall back otherwise.
 */
export function safeHttpUrl(value: string | null | undefined): string | null {
  if (typeof value !== 'string') return null;
  const trimmed = value.trim();
  if (trimmed === '') return null;
  let parsed: URL;
  try {
    parsed = new URL(trimmed);
  } catch {
    return null; // relative or malformed — not a usable external link
  }
  if (!SAFE_PROTOCOLS.has(parsed.protocol)) return null; // javascript:, data:, vbscript:, rtmp:, ...
  return parsed.toString();
}

/** True when `value` is a safe http(s) URL. Convenience for conditional rendering. */
export function isSafeHttpUrl(value: string | null | undefined): boolean {
  return safeHttpUrl(value) !== null;
}
