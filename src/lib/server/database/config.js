import crypto from 'node:crypto';

export const TABLE_NAME = 'taxi_trips';
export const FRAGMENT_CUTOFF = '2025-01-17 00:00:00';

export const ISOLATION_SQL = Object.freeze({
  'READ UNCOMMITTED': 'SET TRANSACTION ISOLATION LEVEL READ UNCOMMITTED',
  'READ COMMITTED': 'SET TRANSACTION ISOLATION LEVEL READ COMMITTED',
  'REPEATABLE READ': 'SET TRANSACTION ISOLATION LEVEL REPEATABLE READ',
  SERIALIZABLE: 'SET TRANSACTION ISOLATION LEVEL SERIALIZABLE',
});

export function getTargetFragment(pickupDatetime) {
  const normalized = String(pickupDatetime).trim().slice(0, 10);
  return normalized < '2025-01-17' ? 'node2' : 'node3';
}

export function normalizeTripKey(raw) {
  if (!raw || typeof raw !== 'object') return null;

  const pickup = raw.tpep_pickup_datetime ?? raw.pickupAt;
  const dropoff = raw.tpep_dropoff_datetime ?? raw.dropoffAt;
  const pu = Number(raw.PULocationID ?? raw.pickupLocation);
  const doLoc = Number(raw.DOLocationID ?? raw.dropoffLocation);
  const distRaw = raw.trip_distance ?? raw.distance;

  if (
    typeof pickup !== 'string' ||
    pickup.trim().length < 10 ||
    typeof dropoff !== 'string' ||
    dropoff.trim().length < 10 ||
    !Number.isInteger(pu) ||
    pu < 1 ||
    !Number.isInteger(doLoc) ||
    doLoc < 1
  ) {
    return null;
  }

  const normalized = {
    tpep_pickup_datetime: pickup.trim().replace('T', ' '),
    tpep_dropoff_datetime: dropoff.trim().replace('T', ' '),
    PULocationID: pu,
    DOLocationID: doLoc,
  };

  if (distRaw !== undefined && distRaw !== null && distRaw !== '') {
    const parsedDist = Number(distRaw);
    if (Number.isFinite(parsedDist) && parsedDist >= 0) {
      normalized.trip_distance = roundDistance(parsedDist);
    }
  }

  return normalized;
}

export function getTripLockKey(trip) {
  return [
    String(trip.tpep_pickup_datetime),
    String(trip.tpep_dropoff_datetime),
    Number(trip.PULocationID),
    Number(trip.DOLocationID),
  ].join('|');
}

export function getTripKeyHash(trip) {
  return crypto.createHash('sha256').update(getTripLockKey(trip)).digest('hex');
}

export function roundDistance(value) {
  return Math.max(0, Math.round(Number(value) * 100) / 100);
}
