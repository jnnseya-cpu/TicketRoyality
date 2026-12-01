import 'server-only';

/**
 * Cloud Scheduler authenticates by sending the bearer token it was configured
 * with (CRON_SECRET). Without this check the endpoints are public: anyone who
 * guesses the path can release every checkout hold on the platform, which during
 * an on-sale is an inventory attack rather than an inconvenience.
 *
 * This lives in backend/ because it is server-only and reads a secret — it must
 * never be reachable from the frontend bundle.
 */
export function isAuthorisedCron(request: Request): boolean {
  const secret = process.env.CRON_SECRET;
  if (!secret) return false;
  return request.headers.get('authorization') === `Bearer ${secret}`;
}
