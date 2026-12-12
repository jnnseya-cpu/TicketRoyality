/**
 * One-off migration: move livestream `streamDetails` off the public event document into the
 * server-only `event_streams` collection, and strip it from the event.
 *
 * WHY: a published event document is world-readable, so a stream URL stored on it could be
 * read with a direct Firestore query and the paid stream watched without a ticket. The code
 * now reads/writes `event_streams/{eventId}` (denied to all clients) and only falls back to
 * the on-event field for events not yet migrated. This script removes that fallback's reason
 * to exist by migrating the old events.
 *
 * It is idempotent and safe to re-run: it copies `streamDetails` into `event_streams/{id}`
 * only when that document does not already exist, then deletes the field from the event.
 *
 *   # once, if not already authenticated for the project
 *   gcloud auth application-default login
 *
 *   npm run migrate:streams -- --project ticketroyality-prod --dry-run
 *   npm run migrate:streams -- --project ticketroyality-prod
 */
import { initializeApp, applicationDefault, getApps } from 'firebase-admin/app';
import { getFirestore, FieldValue } from 'firebase-admin/firestore';

const args = process.argv.slice(2);
const dryRun = args.includes('--dry-run');
function flag(name: string): string | undefined {
  const i = args.indexOf(`--${name}`);
  return i === -1 ? undefined : args[i + 1];
}
const projectId =
  flag('project') ?? process.env.GOOGLE_CLOUD_PROJECT ?? process.env.FIREBASE_PROJECT_ID;

function die(message: string): never {
  console.error(`\n✗ ${message}\n`);
  process.exit(1);
}
if (!projectId) die('No project. Pass --project <project-id> or set GOOGLE_CLOUD_PROJECT.');

async function main() {
  if (getApps().length === 0) {
    initializeApp({ credential: applicationDefault(), projectId });
  }
  const db = getFirestore();

  // streamDetails only ever existed on livestream events.
  const snap = await db.collection('events').where('eventType', '==', 'livestream').get();
  console.log(`\nFound ${snap.size} livestream event(s)${dryRun ? ' (dry run)' : ''}.\n`);

  let migrated = 0;
  let alreadyDone = 0;
  let noDetails = 0;

  for (const doc of snap.docs) {
    const data = doc.data() as { streamDetails?: Record<string, unknown> };
    const details = data.streamDetails;

    if (!details) {
      noDetails += 1;
      continue; // already stripped, or never had any
    }

    const targetRef = db.collection('event_streams').doc(doc.id);
    const target = await targetRef.get();

    if (dryRun) {
      console.log(`  would migrate ${doc.id}${target.exists ? ' (event_streams already set — would only strip)' : ''}`);
      migrated += 1;
      continue;
    }

    if (!target.exists) {
      await targetRef.set(details);
    } else {
      alreadyDone += 1;
    }
    // Remove the field from the public event document either way.
    await doc.ref.update({ streamDetails: FieldValue.delete() });
    migrated += 1;
    console.log(`  ✓ ${doc.id}`);
  }

  console.log(
    `\nDone. ${migrated} migrated/stripped, ${alreadyDone} already in event_streams, ` +
      `${noDetails} had no details.\n`
  );
}

main().catch((error) => die(error instanceof Error ? error.message : String(error)));
