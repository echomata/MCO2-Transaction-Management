import { randomBytes } from 'node:crypto';
import { setTimeout as delay } from 'node:timers/promises';
import mysql from 'mysql2/promise';
import { buildNodeConfig } from '../database/node.js';

const idParam = 'CAST(CAST(? AS CHAR) AS UNSIGNED)';
const fragmentDates = { node2: '2025-01-16', node3: '2025-01-17' };

export class ExperimentError extends Error {}

// Each participant gets its own MySQL session, even when two use the same node.
export async function withSession(node, action) {
  const connection = await mysql.createConnection(buildNodeConfig(Number(node.slice(-1))));
  try {
    return await action(connection);
  } finally {
    await connection.end();
  }
}

async function transaction(connection, action) {
  await connection.query('SET TRANSACTION ISOLATION LEVEL READ COMMITTED');
  await connection.beginTransaction();
  try {
    const result = await action();
    await connection.commit();
    return result;
  } catch (error) {
    await connection.rollback();
    throw error;
  }
}

async function distance(connection, id) {
  const [rows] = await connection.query({
    sql: 'SELECT trip_distance FROM taxi_trips WHERE trip_id = ' + idParam,
    values: [id],
    timeout: 5000
  });
  return rows[0]?.trip_distance ?? null;
}

function expectDistance(actual, expected, node) {
  if (actual !== expected) {
    throw new ExperimentError(`Expected ${expected} mi on ${node}, observed ${actual ?? 'no row'}.`);
  }
}

export async function waitForReplica(central, id, expected) {
  const deadline = Date.now() + 10000;
  let actual;
  do {
    actual = await distance(central, id);
    if (actual === expected) return actual;
    await delay(100);
  } while (Date.now() < deadline);
  throw new ExperimentError(`Node 1 did not reach ${expected ?? 'no row'} for trip ${id}. Last read: ${actual ?? 'no row'}.`);
}

async function readRead(central, owner, fragment) {
  const [rows] = await owner.query('SELECT CAST(trip_id AS CHAR) AS id FROM taxi_trips ORDER BY trip_id LIMIT 1');
  if (!rows.length) throw new ExperimentError(`No trip is available on ${fragment}.`);
  const id = rows[0].id;

  // Both transactions have begun before either SELECT is issued.
  return transaction(central, () => transaction(owner, async () => {
    const [centralRead, fragmentRead] = await Promise.all([distance(central, id), distance(owner, id)]);
    if (fragmentRead === null) throw new ExperimentError(`Trip ${id} disappeared during the run.`);
    expectDistance(centralRead, fragmentRead, 'node1');
    return { id, centralRead, fragmentRead, steps: [
      `Node 1 and Node ${fragment.slice(-1)} opened read transactions for trip ${id}.`,
      `Node 1 read ${centralRead} mi. Node ${fragment.slice(-1)} read ${fragmentRead} mi.`
    ] };
  }));
}

async function writeRead(central, owner, fragment) {
  const other = fragment === 'node2' ? 'node3' : 'node2';
  const day = fragmentDates[fragment];

  // Use the unused 01 prefix, separate from imported IDs and the app's 10/11 prefixes.
  const id = ((1n << 62n) | (randomBytes(8).readBigUInt64BE() & ((1n << 62n) - 1n))).toString();
  await owner.execute(
    `INSERT INTO taxi_trips (trip_id, tpep_pickup_datetime, tpep_dropoff_datetime,
      PULocationID, DOLocationID, trip_distance) VALUES (${idParam}, ?, ?, 1, 2, 4.50)`,
    [id, day + ' 10:00:00', day + ' 10:15:00']
  );
  try {
    await waitForReplica(central, id, '4.50');
    const reads = await transaction(owner, async () => {
      await owner.execute('UPDATE taxi_trips SET trip_distance = 5.50 WHERE trip_id = ' + idParam, [id]);
      const writerRead = await distance(owner, id);
      expectDistance(writerRead, '5.50', fragment);
      // The non-owning fragment has no copy. Route its read to a separate session on the owner, where the writer still holds the row lock.
      const [centralRead, routedRead] = await Promise.allSettled([
        transaction(central, () => distance(central, id)),
        withSession(other, (remote) => transaction(remote, async () => {
          if (await distance(remote, id) !== null) {
            throw new ExperimentError(`Trip ${id} unexpectedly exists on both fragments.`);
          }
          return withSession(fragment, (reader) => transaction(reader, () => distance(reader, id)));
        }))
      ]);
      for (const result of [centralRead, routedRead]) {
        if (result.status === 'rejected') throw result.reason;
        expectDistance(result.value, '4.50', 'reader');
      }
      return { writerRead, centralRead: centralRead.value, routedRead: routedRead.value };
    });
    const finalFragment = await distance(owner, id);
    expectDistance(finalFragment, '5.50', fragment);
    const finalCentral = await waitForReplica(central, id, '5.50');
    return { id, ...reads, finalFragment, finalCentral, steps: [
      `Trip ${id} started at 4.50 mi on Node 1 and Node ${fragment.slice(-1)}.`,
      `Before commit, the writer on Node ${fragment.slice(-1)} read its own update of ${reads.writerRead} mi.`,
      `While the update was open, Node 1 read ${reads.centralRead} mi. Node ${other.slice(-1)} had no copy and its read through Node ${fragment.slice(-1)} returned ${reads.routedRead} mi.`,
      `After commit and replication, Node 1 read ${finalCentral} mi and Node ${fragment.slice(-1)} read ${finalFragment} mi.`,
      'The temporary trip was removed from the fragment and Node 1.'
    ] };
  } finally {
    try {
      await owner.execute('DELETE FROM taxi_trips WHERE trip_id = ' + idParam, [id]);
      await waitForReplica(central, id, null);
    } catch (error) {
      throw new ExperimentError(`Could not confirm cleanup of demo trip ${id} on ${fragment} and Node 1.`, { cause: error });
    }
  }
}

export async function runReadCase(caseNumber, fragment) {
  if (![1, 2].includes(caseNumber) || !Object.hasOwn(fragmentDates, fragment)) {
    throw new ExperimentError('Choose case 1 or 2 and fragment 2 or 3.');
  }
  return withSession('node1', (central) => withSession(fragment, (owner) =>
    caseNumber === 1 ? readRead(central, owner, fragment) : writeRead(central, owner, fragment)
  ));
}