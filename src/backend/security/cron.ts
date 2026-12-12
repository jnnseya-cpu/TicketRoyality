import 'server-only';
import { timingSafeEqual } from 'node:crypto';

/**
 * Cloud Scheduler authenticates by sending the bearer token it was configured
 * with (CRON_SECRET). Without this check the endpoints are public: anyone who
 * guesses the path can release every checkout hold on the platform, which during
 * an on-sale is an inventory attack rather than an inconvenience.
 *
 * This lives in backend/ because it is server-only and reads a secret — it must
 * never be reachable from the frontend bundle.
 *
 * The comparison is constant-time: a `===` short-circuits on the first differing
 * byte, which over many requests leaks the secret one byte at a time. The same
 * pattern guards every other HMAC check on the platform (redeem, box-office, ...).
 */
export function isAuthorisedCron(request: Request): boolean {
  const secret = process.env.CRON_SECRET;
  if (!secret) return false;
  const header = request.headers.get('authorization');
  if (!header) return false;
  const given = Buffer.from(header);
  const expected = Buffer.from(`Bearer ${secret}`);
  // timingSafeEqual throws on a length mismatch, so gate on length first.
  return given.length === expected.length && timingSafeEqual(given, expected);
}
