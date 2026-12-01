import { buildTripQuery, PAGE_SIZE } from '../../src/lib/server/database/trip-query.js';

const trips = Array.from({ length: PAGE_SIZE + 2 }, (_, i) => {
  const day = String(i + 1).padStart(2, '0');
  return {
    tripId: String(9007199254740993n + BigInt(i)),
    pickupAt: `2025-01-${day} 08:00:00`,
    dropoffAt: `2025-01-${day} 08:30:00`,
    pickupLocation: i <= PAGE_SIZE ? 101 : 203,
    dropoffLocation: 202,
    distance: '3.50'
  };
});

export async function listTrips(searchParams) {
  const { filters, page } = buildTripQuery(searchParams);
  const matches = trips.filter((trip) => {
    const date = trip.pickupAt.slice(0, 10);
    return (
      (!filters.from || date >= filters.from) &&
      (!filters.to || date <= filters.to) &&
      (!filters.pickup || trip.pickupLocation === Number(filters.pickup)) &&
      (!filters.dropoff || trip.dropoffLocation === Number(filters.dropoff))
    );
  });
  const offset = (page - 1) * PAGE_SIZE;
  return {
    trips: matches.slice(offset, offset + PAGE_SIZE),
    filters,
    page,
    pageSize: PAGE_SIZE,
    hasNext: offset + PAGE_SIZE < matches.length,
    reachedPageLimit: false
  };
}

export async function writeTrip(node, original, updated) {
  const index = trips.findIndex((trip) => trip.tripId === original.tripId);
  const trip = trips[index];
  if (
    !trip ||
    node !== (trip.pickupAt < '2025-01-17' ? 'node2' : 'node3') ||
    !Object.keys(trip).every((key) => trip[key] === original[key])
  )
    return false;
  if (updated) Object.assign(trip, updated);
  else trips.splice(index, 1);
  return true;
}
export async function createTrip(node, tripId, trip) {
  if (node !== (trip.pickupAt < '2025-01-17' ? 'node2' : 'node3'))
    throw new Error('Wrong fragment');
  const existing = trips.find((row) => row.tripId === tripId);
  if (existing) return Object.keys(trip).every((key) => existing[key] === trip[key]);
  trips.push({ ...trip, tripId });
  return true;
}