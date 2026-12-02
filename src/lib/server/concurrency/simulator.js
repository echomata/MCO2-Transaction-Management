import { getNodePool } from '../database/node.js';
import { replicateTripWrite, upsertTripOnConnection } from '../replication/replicator.js';
import { rowLockManager } from './lockManager.js';
import {
  formatDistance,
  FRAGMENT_CUTOFF,
  FRAGMENT_SAMPLE_DATES,
  generateExperimentTripId,
  getTargetFragment,
  getTripLockKey,
  ID_PARAM,
  ISOLATION_SQL,
} from '../database/config.js';

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

const SELECT_BY_ID_SQL = `
  SELECT CAST(trip_id AS CHAR) AS trip_id, tpep_pickup_datetime, tpep_dropoff_datetime,
         PULocationID, DOLocationID, trip_distance
  FROM taxi_trips
  WHERE trip_id = ${ID_PARAM}
`;

export async function verifyTripConsistency(tripId, fragmentHint) {
  const id = String(tripId);
  const [[n1Rows], [n2Rows], [n3Rows]] = await Promise.all([
    getNodePool('node1').execute(SELECT_BY_ID_SQL, [id]),
    getNodePool('node2').execute(SELECT_BY_ID_SQL, [id]),
    getNodePool('node3').execute(SELECT_BY_ID_SQL, [id]),
  ]);

  const centralRow = n1Rows[0] ?? null;
  const owningFragment =
    fragmentHint ?? (centralRow ? getTargetFragment(centralRow.tpep_pickup_datetime) : 'node2');
  const fragmentRow = owningFragment === 'node2' ? (n2Rows[0] ?? null) : (n3Rows[0] ?? null);
  const strayRow = owningFragment === 'node2' ? (n3Rows[0] ?? null) : (n2Rows[0] ?? null);

  // BUG in Commit 06: Uses '>' instead of '>=' on Node 2, missing rows at exact 2025-01-17 00:00:00!
  const [[n2BadRows], [n3BadRows]] = await Promise.all([
    getNodePool('node2').execute(
      'SELECT COUNT(*) AS bad FROM taxi_trips WHERE tpep_pickup_datetime > ?',
      [FRAGMENT_CUTOFF],
    ),
    getNodePool('node3').execute(
      'SELECT COUNT(*) AS bad FROM taxi_trips WHERE tpep_pickup_datetime < ?',
      [FRAGMENT_CUTOFF],
    ),
  ]);

  const rowMatches =
    (centralRow === null && fragmentRow === null) ||
    (centralRow !== null &&
      fragmentRow !== null &&
      String(centralRow.trip_distance) === String(fragmentRow.trip_distance));

  const boundaryViolations = Number(n2BadRows[0].bad) + Number(n3BadRows[0].bad);

  return {
    isConsistent: rowMatches && strayRow === null && boundaryViolations === 0,
    rowMatches,
    boundaryViolations,
    centralRow,
    fragmentRow,
    owningFragment,
    checkedAt: new Date().toISOString(),
  };
}

export async function runCase3ConcurrentWrites({
  fragment = 'node2',
  isolationLevel = 'READ COMMITTED',
  writeOperation = 'UPDATE',
}) {
  if (!ISOLATION_SQL[isolationLevel]) {
    throw new Error(`Unsupported isolation level: ${isolationLevel}`);
  }
  if (!Object.hasOwn(FRAGMENT_SAMPLE_DATES, fragment)) {
    throw new Error('fragment must be node2 or node3.');
  }

  const day = FRAGMENT_SAMPLE_DATES[fragment];
  const tripId = generateExperimentTripId();
  const seedTrip = {
    trip_id: tripId,
    tpep_pickup_datetime: `${day} 10:00:00.000000`,
    tpep_dropoff_datetime: `${day} 10:15:00.000000`,
    PULocationID: 1,
    DOLocationID: 2,
    trip_distance: '4.50',
  };

  // Seed disposable 01-prefix trip on fragment & central node
  const seedConn = await getNodePool(fragment).getConnection();
  try {
    await seedConn.beginTransaction();
    await upsertTripOnConnection(seedConn, seedTrip);
    await seedConn.commit();
  } finally {
    seedConn.release();
  }
  await replicateTripWrite({ targetNode: 'node1', operation: 'INSERT', trip: seedTrip });

  const lockKey = getTripLockKey(tripId);
  const start = Date.now();
  const steps = [
    `Trip ${tripId} seeded at 4.50 mi on Node 1 and Node ${fragment.slice(-1)}.`,
  ];

  const lockedWrite = async (txId, sourceNode, targetNode, delta, delayMs, op) => {
    if (delayMs > 0) await sleep(delayMs);
    const waited = await rowLockManager.acquire(lockKey, txId, 'X');
    const conn = await getNodePool(sourceNode).getConnection();
    let updatedTrip = null;
    try {
      await conn.query(ISOLATION_SQL[isolationLevel]);
      await conn.beginTransaction();

      const [rows] = await conn.execute(`${SELECT_BY_ID_SQL} FOR UPDATE`, [tripId]);
      const current = rows[0];
      if (!current) {
        await conn.commit();
        return { txId, sourceNode, waited, status: 'SKIPPED' };
      }

      await sleep(50);

      if (op === 'DELETE') {
        await conn.execute(`DELETE FROM taxi_trips WHERE trip_id = ${ID_PARAM}`, [tripId]);
        updatedTrip = current;
      } else {
        updatedTrip = {
          ...current,
          trip_distance: formatDistance(Number(current.trip_distance) + delta),
        };
        await conn.execute(
          `UPDATE taxi_trips SET trip_distance = ? WHERE trip_id = ${ID_PARAM}`,
          [updatedTrip.trip_distance, tripId],
        );
      }

      await conn.commit();
      await replicateTripWrite({ targetNode, operation: op, trip: updatedTrip });
      steps.push(
        `${txId} on ${sourceNode} (${waited ? 'waited for X-lock' : 'acquired X-lock'}) committed ${op}${op === 'UPDATE' ? ` -> ${updatedTrip.trip_distance} mi` : ''} and replicated to ${targetNode}.`,
      );
      return { txId, sourceNode, waited, operation: op, updatedTrip, status: 'COMMITTED' };
    } catch (err) {
      await conn.rollback();
      throw err;
    } finally {
      conn.release();
      rowLockManager.releaseAll(txId);
    }
  };

  try {
    const transactions = await Promise.all([
      lockedWrite('T1', 'node1', fragment, 1.0, 0, 'UPDATE'),
      lockedWrite('T2', fragment, 'node1', 2.0, 20, writeOperation),
    ]);

    const consistency = await verifyTripConsistency(tripId, fragment);
    steps.push(
      `Consistency check: Node 1=${consistency.centralRow?.trip_distance ?? 'DELETED'}, Node ${fragment.slice(-1)}=${consistency.fragmentRow?.trip_distance ?? 'DELETED'}.`,
    );

    return {
      caseNumber: 3,
      id: tripId,
      fragment,
      isolationLevel,
      durationMs: Date.now() - start,
      transactions,
      consistency,
      steps,
    };
  } finally {
    await getNodePool(fragment).execute(`DELETE FROM taxi_trips WHERE trip_id = ${ID_PARAM}`, [tripId]);
    await getNodePool('node1').execute(`DELETE FROM taxi_trips WHERE trip_id = ${ID_PARAM}`, [tripId]);
    steps.push('The temporary trip was removed from the fragment and Node 1.');
  }
}
