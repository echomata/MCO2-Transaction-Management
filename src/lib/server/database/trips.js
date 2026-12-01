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
const tripIdParameter = 'CAST(CAST(? AS CHAR) AS UNSIGNED)';
const matchTrip =
  ` WHERE trip_id = ${tripIdParameter} AND ` +
  columns.map((column) => column + ' = ?').join(' AND ');

const retryableConnectionErrors = new Set([
  'ETIMEDOUT',
  'ECONNRESET',
  'ECONNREFUSED',
  'EPIPE',
  'PROTOCOL_CONNECTION_LOST'
]);

export async function createTrip(node, tripId, trip) {
  const pool = getNodePool(node);
  const params = [tripId, ...values(trip)];
  const sql = `INSERT INTO taxi_trips (trip_id, ${columns.join(', ')}) VALUES (${tripIdParameter}, ?, ?, ?, ?, ?)`;
  const startedAt = performance.now();
  try {
    await pool.execute(sql, params).catch((error) => {
      if (!retryableConnectionErrors.has(error.code)) throw error;
      console.warn('[trips] Retrying insert on', node, error.code);
      return pool.execute(sql, params);
    });
    return true;
  } catch (error) {
    if (error.code !== 'ER_DUP_ENTRY') throw error;
    // A response may have been lost after MySQL committed the first insert.
    const [rows] = await pool.execute('SELECT 1 FROM taxi_trips' + matchTrip, params);
    return rows.length === 1;
  } finally {
    const elapsedMs = Math.round(performance.now() - startedAt);
    if (elapsedMs >= 1000) console.warn('[trips] Slow save', { node, elapsedMs });
  }
}

export async function writeTrip(node, original, updated) {
  const params = [original.tripId, ...values(original)];
  const sql = updated
    ? 'UPDATE taxi_trips SET ' + columns.map((column) => column + ' = ?').join(', ')
    : 'DELETE FROM taxi_trips';
  const [result] = await getNodePool(node).execute(
    sql + matchTrip,
    updated ? [...values(updated), ...params] : params
  );
  return result.affectedRows === 1;
}