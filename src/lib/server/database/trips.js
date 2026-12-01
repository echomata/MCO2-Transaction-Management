import mysql from 'mysql2/promise';
import { getNodePool } from './node.js';
import { buildTripQuery, PAGE_SIZE, MAX_PAGE } from './trip-query.js';

let pool;

function getPool() {
  if (!pool) {
    const host = process.env.MYSQL_NODE1_HOST;
    const password = process.env.MYSQL_NODE1_PASSWORD;
    const port = Number(process.env.MYSQL_NODE1_PORT || 3306);
    if (!host || !password || !Number.isInteger(port) || port < 1 || port > 65535) {
      throw new Error('Database configuration is incomplete.');
    }
    pool = mysql.createPool({
      host,
      port,
      password,
      user: process.env.MYSQL_USER || 'mco2_app',
      database: process.env.MYSQL_DATABASE || 'mco2_distributed',
      dateStrings: true,
      connectTimeout: 3000,
      connectionLimit: 3,
      waitForConnections: true,
      queueLimit: 10
    });
  }
  return pool;
}

export async function listTrips(searchParams) {
  const query = buildTripQuery(searchParams);
  const [rows] = await getPool().query({ sql: query.sql, values: query.values, timeout: 7000 });
  return {
    trips: rows.slice(0, PAGE_SIZE).map((row) => ({
      tripId: row.trip_id,
      pickupAt: row.tpep_pickup_datetime,
      dropoffAt: row.tpep_dropoff_datetime,
      pickupLocation: row.PULocationID,
      dropoffLocation: row.DOLocationID,
      distance: String(row.trip_distance)
    })),
    filters: query.filters,
    page: query.page,
    hasNext: rows.length > PAGE_SIZE && query.page < MAX_PAGE,
    reachedPageLimit: query.page === MAX_PAGE && rows.length > PAGE_SIZE,
    pageSize: PAGE_SIZE
  };
}
export async function writeTrip(node, original, updated) {
  const columns = [
    'tpep_pickup_datetime',
    'tpep_dropoff_datetime',
    'PULocationID',
    'DOLocationID',
    'trip_distance'
  ];
  const values = (trip) => [
    trip.pickupAt,
    trip.dropoffAt,
    trip.pickupLocation,
    trip.dropoffLocation,
    trip.distance
  ];
  const where = ' WHERE trip_id = CAST(? AS UNSIGNED) AND ' + columns.map((column) => column + ' = ?').join(' AND ');
  const params = [original.tripId, ...values(original)];
  const sql = updated
    ? 'UPDATE taxi_trips SET ' + columns.map((column) => column + ' = ?').join(', ')
    : 'DELETE FROM taxi_trips';
  const [result] = await getNodePool(node).execute(
    sql + where,
    updated ? [...values(updated), ...params] : params
  );
  return result.affectedRows === 1;
}