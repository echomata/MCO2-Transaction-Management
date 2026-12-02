import { randomBytes } from 'node:crypto';

export const TABLE_NAME = 'taxi_trips';
export const FRAGMENT_CUTOFF = '2025-01-17 00:00:00';
export const ID_PARAM = 'CAST(CAST(? AS CHAR) AS UNSIGNED)';

export const FRAGMENT_SAMPLE_DATES = Object.freeze({
  node2: '2025-01-16',
  node3: '2025-01-17',
});

export const ISOLATION_SQL = Object.freeze({
  'READ UNCOMMITTED': 'SET TRANSACTION ISOLATION LEVEL READ UNCOMMITTED',
  'READ COMMITTED': 'SET TRANSACTION ISOLATION LEVEL READ COMMITTED',
  'REPEATABLE READ': 'SET TRANSACTION ISOLATION LEVEL REPEATABLE READ',
  SERIALIZABLE: 'SET TRANSACTION ISOLATION LEVEL SERIALIZABLE',
});

/**
 * Matches database/scripts/split_taxi.py and routes/trips/+server.js:
 * - Node 2: tpep_pickup_datetime < '2025-01-17'
 * - Node 3: tpep_pickup_datetime >= '2025-01-17'
 */
export function getTargetFragment(pickupDatetime) {
  const normalized = String(pickupDatetime).trim().slice(0, 10);
  return normalized < '2025-01-17' ? 'node2' : 'node3';
}

/**
 * Generates an unused 01-prefixed 64-bit unsigned BIGINT trip_id string,
 * matching read-cases.js so experiment rows never collide with imported (00)
 * or app-created Node 2 (10) / Node 3 (11) trip IDs.
 */
export function generateExperimentTripId() {
  return ((1n << 62n) | (randomBytes(8).readBigUInt64BE() & ((1n << 62n) - 1n))).toString();
}

export function isValidTripId(value) {
  if (typeof value !== 'string' || !/^\d{1,20}$/.test(value)) return false;
  return BigInt(value) <= 18446744073709551615n;
}

export function roundDistance(value) {
  return Math.max(0, Math.round(Number(value) * 100) / 100);
}

export function formatDistance(value) {
  return roundDistance(value).toFixed(2);
}

export function getTripLockKey(tripIdOrTrip) {
  if (typeof tripIdOrTrip === 'string' || typeof tripIdOrTrip === 'number') {
    return `trip:${String(tripIdOrTrip)}`;
  }
  const id = tripIdOrTrip?.trip_id ?? tripIdOrTrip?.tripId;
  if (id !== undefined && id !== null) return `trip:${String(id)}`;
  return [
    String(tripIdOrTrip.tpep_pickup_datetime ?? tripIdOrTrip.pickupAt),
    String(tripIdOrTrip.tpep_dropoff_datetime ?? tripIdOrTrip.dropoffAt),
    Number(tripIdOrTrip.PULocationID ?? tripIdOrTrip.pickupLocation),
    Number(tripIdOrTrip.DOLocationID ?? tripIdOrTrip.dropoffLocation),
  ].join('|');
}
