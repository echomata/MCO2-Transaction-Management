import { json } from '@sveltejs/kit';
import { runFailureRecoverySimulation } from '#lib/server/recovery/recoveryManager.js';
import { isValidTripId } from '#lib/server/database/config.js';

const VALID_CASES = new Set([1, 2, 3, 4]);
const VALID_FRAGMENTS = new Set(['node2', 'node3']);
const VALID_OPS = new Set(['INSERT', 'UPDATE']);

export async function POST({ request }) {
  const body = await request.json().catch(() => null);
  if (!body || typeof body !== 'object') {
    return json({ error: 'Request body must be valid JSON.' }, { status: 400 });
  }

  const caseNumber = Number(body.caseNumber);
  const targetFragment = body.targetFragment ?? 'node2';
  const writeOperation = body.writeOperation ?? 'UPDATE';
  const tripId = body.tripId !== undefined ? String(body.tripId) : undefined;

  if (!VALID_CASES.has(caseNumber)) {
    return json({ error: 'caseNumber must be 1, 2, 3, or 4.' }, { status: 400 });
  }
  if (!VALID_FRAGMENTS.has(targetFragment)) {
    return json({ error: 'targetFragment must be node2 or node3.' }, { status: 400 });
  }
  if (!VALID_OPS.has(writeOperation)) {
    return json({ error: 'writeOperation must be INSERT or UPDATE.' }, { status: 400 });
  }
  if (tripId !== undefined && !isValidTripId(tripId)) {
    return json({ error: 'tripId must be an unsigned 64-bit integer string.' }, { status: 400 });
  }

  try {
    const result = await runFailureRecoverySimulation({
      caseNumber,
      targetFragment,
      writeOperation,
      tripId,
    });
    return json(result);
  } catch (err) {
    return json(
      { error: err instanceof Error ? err.message : 'Recovery simulation failed.' },
      { status: 400 },
    );
  }
}
