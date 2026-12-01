import { json } from '@sveltejs/kit';
import { writeTrip } from '#lib/server/database/trips.js';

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
  const original = body?.original;
  if (
    !original ||
    typeof original.tripId !== 'string' ||
    !/^\d{1,20}$/.test(original.tripId) ||
    BigInt(original.tripId) > 18446744073709551615n ||
    !timestamp(original.pickupAt) ||
    !timestamp(original.dropoffAt) ||
    !Number.isInteger(original.pickupLocation) ||
    !Number.isInteger(original.dropoffLocation) ||
    typeof original.distance !== 'string' ||
    !/^-?\d{1,8}(\.\d{1,2})?$/.test(original.distance)
  ) {
    return message('Invalid original trip.', 400);
  }

  const node = fragment(original.pickupAt);
  let updated = null;
  if (body.operation === 'edit') {
    const draft = body.draft;
    const pickupAt = timestamp(draft?.pickupAt);
    const dropoffAt = timestamp(draft?.dropoffAt);
    if (!pickupAt || !dropoffAt || dropoffAt <= pickupAt)
      return message('Check the pickup and drop-off times.', 400);
    if (fragment(pickupAt) !== node)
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
  } else if (body.operation !== 'delete') {
    return message('Unknown trip operation.', 400);
  }
  try {
    const matched = await writeTrip(node, original, updated);
    if (!matched)
      return message('This trip changed or was deleted. Refresh before trying again.', 409);
    return message(updated ? 'Trip saved.' : 'Trip deleted.', 200);
  } catch {
    return message('Could not confirm the change. Refresh to check the trip before retrying.', 503);
  }
}
