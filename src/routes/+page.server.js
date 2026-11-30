import { listTrips } from '#lib/server/database/trips.js';
import { readTripFilters, TripFilterError, PAGE_SIZE } from '#lib/server/database/trip-query.js';

export async function load({ url, setHeaders }) {
  setHeaders({ 'cache-control': 'no-store' });
  try {
    return { ...(await listTrips(url.searchParams)), error: null, connected: true };
  } catch (error) {
    const invalidFilters = error instanceof TripFilterError;
    return {
      trips: [],
      filters: readTripFilters(url.searchParams),
      page: 1,
      pageSize: PAGE_SIZE,
      hasNext: false,
      reachedPageLimit: false,
      connected: false,
      error: invalidFilters
        ? error.message
        : 'Trips could not be loaded. Check the database connection or narrow your filters, then try again.'
    };
  }
}