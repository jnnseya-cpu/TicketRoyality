import { NextResponse } from 'next/server';

import { requireUser } from '@/backend/auth/require-user';
import { getStreamDetailsForOwner, saveStreamDetails } from '@/backend/services/streaming';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

/**
 * Livestream details for one event, held in the server-only `event_streams` collection so
 * the stream URL is never on the world-readable event document.
 *
 * `GET`  — the owning organiser reads back the stored details to prefill the edit form.
 * `POST` — the owning organiser saves them. Both prove event ownership from the verified
 *          token, never the body; the URL scheme is validated server-side in `saveStreamDetails`.
 */
export async function GET(request: Request, { params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  const caller = await requireUser(request);
  if (!caller.ok) return NextResponse.json({ error: caller.error }, { status: caller.status });

  const result = await getStreamDetailsForOwner(id, caller.uid);
  if (!result.ok) return NextResponse.json({ error: result.error }, { status: result.status });
  return NextResponse.json(
    { details: result.details },
    { headers: { 'Cache-Control': 'no-store' } }
  );
}

export async function POST(request: Request, { params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  const caller = await requireUser(request);
  if (!caller.ok) return NextResponse.json({ error: caller.error }, { status: caller.status });

  let body: {
    streamUrl?: string;
    chatEnabled?: boolean;
    replayUrl?: string;
    replayUntil?: string;
    openMinutesBefore?: number;
  };
  try {
    body = await request.json();
  } catch {
    return NextResponse.json({ error: 'Malformed request.' }, { status: 400 });
  }

  const result = await saveStreamDetails(id, caller.uid, {
    streamUrl: typeof body.streamUrl === 'string' ? body.streamUrl : undefined,
    chatEnabled: Boolean(body.chatEnabled),
    replayUrl: typeof body.replayUrl === 'string' ? body.replayUrl : undefined,
    replayUntil: typeof body.replayUntil === 'string' ? body.replayUntil : undefined,
    openMinutesBefore:
      typeof body.openMinutesBefore === 'number' ? body.openMinutesBefore : undefined,
  });
  if (!result.ok) return NextResponse.json({ error: result.error }, { status: result.status });
  return NextResponse.json({ ok: true });
}
