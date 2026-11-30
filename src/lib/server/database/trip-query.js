export const PAGE_SIZE = 20;
export const MAX_PAGE = 500;
const filterNames = ['from', 'to', 'pickup', 'dropoff'];

export class TripFilterError extends Error {}

export function readTripFilters(searchParams) {
  return Object.fromEntries(
    filterNames.map((name) => [name, (searchParams.get(name) || '').trim()])
  );
}

function isDate(value) {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(value) || value < '1000-01-01' || value > '9999-12-30')
    return false;
  const date = new Date(`${value}T00:00:00Z`);
  return !Number.isNaN(date.getTime()) && date.toISOString().slice(0, 10) === value;
}

export function buildTripQuery(searchParams) {
  const filters = readTripFilters(searchParams);
  const pageValue = searchParams.get('page') || '1';
  if (!/^\d+$/.test(pageValue) || Number(pageValue) < 1 || Number(pageValue) > MAX_PAGE) {
    throw new TripFilterError(`Page must be between 1 and ${MAX_PAGE}.`);
  }
  const page = Number(pageValue);
  for (const name of ['from', 'to']) {
    if (filters[name] && !isDate(filters[name]))
      throw new TripFilterError('Enter a valid pickup date.');
  }
  if (filters.from && filters.to && filters.from > filters.to) {
    throw new TripFilterError('The end date must be on or after the start date.');
  }
  for (const name of ['pickup', 'dropoff']) {
    if (
      filters[name] &&
      (!/^[1-9]\d*$/.test(filters[name]) || Number(filters[name]) > 2147483647)
    ) {
      throw new TripFilterError('Location IDs must be positive whole numbers.');
    }
  }

  const conditions = [];
  const values = [];
  if (filters.from) {
    conditions.push('tpep_pickup_datetime >= ?');
    values.push(`${filters.from} 00:00:00`);
  }
  if (filters.to) {
    conditions.push('tpep_pickup_datetime < DATE_ADD(?, INTERVAL 1 DAY)');
    values.push(`${filters.to} 00:00:00`);
  }
  if (filters.pickup) {
    conditions.push('PULocationID = ?');
    values.push(Number(filters.pickup));
  }
  if (filters.dropoff) {
    conditions.push('DOLocationID = ?');
    values.push(Number(filters.dropoff));
  }
  const where = conditions.length ? ` WHERE ${conditions.join(' AND ')}` : '';
  // Fetch one extra row to detect the next page without counting the entire table.
  const sql = `SELECT /*+ MAX_EXECUTION_TIME(5000) */ tpep_pickup_datetime, tpep_dropoff_datetime,
    PULocationID, DOLocationID, trip_distance FROM taxi_trips${where} LIMIT ? OFFSET ?`;
  values.push(PAGE_SIZE + 1, (page - 1) * PAGE_SIZE);
  return { sql, values, filters, page };
}