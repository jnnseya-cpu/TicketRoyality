import { NextResponse } from 'next/server';

import { requireUser } from '@/backend/auth/require-user';
import { saleTickets } from '@/backend/services/box-office';
import { callerIp, checkLogin, recordFailure } from '@/backend/security/login-guard';

export const dynamic = 'force-dynamic';

/**
 * The tickets a door sale issued, so the box office can show the buyer their QR on the
 * spot. Authorised by the sale's event — the owning organiser (token) or a valid door PIN.
 * Returns an empty list while issuance is still catching up, so the caller polls.
 */
export async function GET(request: Request) {
  const url = new URL(request.url);
  const saleId = url.searchParams.get('saleId') ?? '';
  const pin = url.searchParams.get('pin') ?? '';
  if (!saleId) return NextResponse.json({ error: 'Missing sale.' }, { status: 400 });

  if (pin) {
    // Same PIN-guessing throttle as the sell route, keyed by the sale here (the caller only
    // has a saleId at this point). A valid random saleId is already required, so this is the
    // secondary guessing surface — rate-limited all the same.
    const ip = callerIp(request);
    const verdict = await checkLogin(saleId, ip, 'box-office-pin');
    if (!verdict.allowed) {
      return NextResponse.json(
        { error: 'Too many attempts. Wait a few minutes and try again.' },
        {
          status: 429,
          headers: verdict.retryAfter ? { 'Retry-After': String(verdict.retryAfter) } : undefined,
        }
      );
    }
    const result = await saleTickets(saleId, { pin });
    if (!result.ok) {
      await recordFailure(saleId, ip, 'box-office-pin');
      return NextResponse.json({ error: result.error }, { status: 403 });
    }
    return NextResponse.json({ tickets: result.tickets });
  }

  const caller = await requireUser(request);
  if (!caller.ok) return NextResponse.json({ error: caller.error }, { status: caller.status });
  const result = await saleTickets(saleId, { organizerId: caller.uid });
  if (!result.ok) return NextResponse.json({ error: result.error }, { status: 403 });
  return NextResponse.json({ tickets: result.tickets });
}
