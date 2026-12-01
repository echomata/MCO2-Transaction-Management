import { json } from '@sveltejs/kit';
import { createTrip, writeTrip } from '#lib/server/database/trips.js';

function timestamp(value) {
  if (typeof value !== 'string') return null;
  const match = /^([1-9]\d{3}-\d\d-\d\d)[ T](\d\d:\d\d)(?::(\d\d)(?:\.(\d{1,6}))?)?$/.exec(value);
  if (!match) return null;
  const seconds = match[1] + 'T' + match[2] + ':' + (match[3] || '00');
  const date = new Date(seconds + 'Z');
  if (!Number.isFinite(date.getTime()) || date.toISOString().slice(0, 19) !== seconds) return null;
  return seconds.replace('T', ' ') + '.' + (match[4] || '').padEnd(6, '0');
}

const fragment = (date) => (date < '2025-01-17' ? 'node2' : 'node3');
const message = (text, status) => json({ message: text }, { status });

export async function POST({ request, url }) {
  if (request.headers.get('origin') !== url.origin) return message('Invalid request origin.', 403);
  if (request.headers.get('content-type') !== 'application/json')
    return message('Expected JSON.', 415);
  const body = await request.json().catch(() => null);
  const operation = body?.operation;
  if (!['create', 'edit', 'delete'].includes(operation))
    return message('Unknown trip operation.', 400);
  const creating = operation === 'create';
  const original = body.original;
  if (
    !creating &&
    (!original ||
      typeof original.tripId !== 'string' ||
      !/^\d{1,20}$/.test(original.tripId) ||
      BigInt(original.tripId) > 18446744073709551615n ||
      !timestamp(original.pickupAt) ||
      !timestamp(original.dropoffAt) ||
      !Number.isInteger(original.pickupLocation) ||
      !Number.isInteger(original.dropoffLocation) ||
      typeof original.distance !== 'string' ||
      !/^-?\d{1,8}(\.\d{1,2})?$/.test(original.distance))
  ) {
    return message('Invalid original trip.', 400);
  }

  let node = creating ? null : fragment(original.pickupAt);
  let updated = null;
  if (operation !== 'delete') {
    const draft = body.draft;
    const pickupAt = timestamp(draft?.pickupAt);
    const dropoffAt = timestamp(draft?.dropoffAt);
    if (!pickupAt || !dropoffAt || dropoffAt <= pickupAt)
      return message('Check the pickup and drop-off times.', 400);
    if (creating) node = fragment(pickupAt);
    else if (fragment(pickupAt) !== node)
      return message(
        'This pickup date would move the trip to another fragment. Choose a date on the same side of January 17, 2025.',
        400
      );
    const locations = [draft.pickupLocation, draft.dropoffLocation];
    if (!locations.every((id) => Number.isInteger(id) && id >= 1 && id <= 2147483647))
      return message('Enter valid location IDs.', 400);
    if (typeof draft.distance !== 'string' || !/^\d{1,8}(\.\d{1,2})?$/.test(draft.distance))
      return message('Enter a valid distance in miles.', 400);
    updated = { ...draft, pickupAt, dropoffAt };
  }
  try {
    if (creating) {
      if (typeof body.draftKey !== 'string' || !/^[0-3][0-9a-f]{15}$/.test(body.draftKey))
        return message('Invalid draft key. Open a new trip form.', 400);
      const prefix = node === 'node2' ? 2n : 3n;
      const tripId = ((prefix << 62n) | BigInt('0x' + body.draftKey)).toString();
      const saved = await createTrip(node, tripId, updated);
      if (!saved) return message('That draft ID is already in use. Open a new trip form.', 409);
      return json(
        { tripId, message: 'Trip #' + tripId + ' created on Node ' + node.slice(-1) + '.' },
        { status: 201 }
      );
    }
    const matched = await writeTrip(node, original, updated);
    if (!matched)
      return message('This trip changed or was deleted. Refresh before trying again.', 409);
    return message(updated ? 'Trip saved.' : 'Trip deleted.', 200);
  } catch (error) {
    console.error('[trips] Write failed:', { operation, node, code: error.code ?? 'UNKNOWN' });
    if (creating)
      return message(
        'Could not confirm creation. Retry Save trip with the same details in this form.',
        503
      );
    return message('Could not confirm the change. Refresh to check the trip before retrying.', 503);
  }
}
