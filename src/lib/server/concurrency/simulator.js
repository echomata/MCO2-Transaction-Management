import { getNodePool } from '../database/node.js';
import { replicateTripWrite } from '../replication/replicator.js';
import { ExperimentError, waitForReplica, withSession } from './read-cases.js';
import { rowLockManager } from './lockManager.js';
import {
  FRAGMENT_CUTOFF,
  FRAGMENT_SAMPLE_DATES,
  generateExperimentTripId,
  getTargetFragment,
  getTripLockKey,
  ID_PARAM,
  ISOLATION_SQL,
} from '../database/config.js';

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

  const [[n2BadRows], [n3BadRows]] = await Promise.all([
    getNodePool('node2').execute(
      'SELECT COUNT(*) AS bad FROM taxi_trips WHERE tpep_pickup_datetime >= ?',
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
} = {}) {
  if (!Object.hasOwn(ISOLATION_SQL, isolationLevel)) {
    throw new ExperimentError('Choose a supported isolation level.');
  }
  if (!Object.hasOwn(FRAGMENT_SAMPLE_DATES, fragment)) {
    throw new ExperimentError('Choose fragment Node 2 or Node 3.');
  }
  if (!['UPDATE', 'DELETE'].includes(writeOperation)) {
    throw new ExperimentError('Choose UPDATE or DELETE for the second writer.');
  }

  const day = FRAGMENT_SAMPLE_DATES[fragment];
  const tripId = generateExperimentTripId();
  const lockKey = getTripLockKey(tripId);
  const ownerPool = getNodePool(fragment);
  const centralPool = getNodePool('node1');
  const start = Date.now();
  const steps = [];
  const firstDistance = '5.50';
  const finalDistance = writeOperation === 'UPDATE' ? '7.50' : null;

  const lockedWrite = async (label, conn, sourceNode, op, expectedBefore, nextDistance) => {
    const txId = `${tripId}:${label}`;
    const waited = await rowLockManager.acquire(lockKey, txId, 'X');
    try {
      const [rows] = await conn.execute(`${SELECT_BY_ID_SQL} FOR UPDATE`, [tripId]);
      const current = rows[0];
      if (current?.trip_distance !== expectedBefore) {
        throw new ExperimentError(`${sourceNode} expected ${expectedBefore} mi for trip ${tripId}.`);
      }
      const updatedTrip = op === 'DELETE' ? current : { ...current, trip_distance: nextDistance };
      if (op === 'DELETE') {
        await conn.execute(`DELETE FROM taxi_trips WHERE trip_id = ${ID_PARAM}`, [tripId]);
      } else {
        await conn.execute(
          `UPDATE taxi_trips SET trip_distance = ? WHERE trip_id = ${ID_PARAM}`,
          [nextDistance, tripId],
        );
      }

      await conn.commit();
      if (sourceNode === 'node1') {
        // Node 1 has no native channel to the fragment. Copy its committed value before handing off the lock.
        await replicateTripWrite({ targetNode: fragment, operation: op, trip: updatedTrip });
      } else {
        await waitForReplica(centralPool, tripId, nextDistance);
      }
      steps.push(
        `${sourceNode} ${waited ? 'waited for the trip lock, then' : 'got the trip lock and'} read ${current.trip_distance} mi. It committed ${op === 'UPDATE' ? nextDistance + ' mi' : 'the deletion'} and confirmed the change on the other node.`,
      );
      return { txId, sourceNode, waited, operation: op, beforeDistance: current.trip_distance, updatedTrip, status: 'COMMITTED' };
    } catch (error) {
      await conn.rollback();
      throw error;
    } finally {
      rowLockManager.releaseAll(txId);
    }
  };

  await ownerPool.execute(
    `INSERT INTO taxi_trips (trip_id, tpep_pickup_datetime, tpep_dropoff_datetime,
      PULocationID, DOLocationID, trip_distance) VALUES (${ID_PARAM}, ?, ?, 1, 2, 4.50)`,
    [tripId, day + ' 10:00:00', day + ' 10:15:00'],
  );
  try {
    await waitForReplica(centralPool, tripId, '4.50');
    steps.push(`Trip ${tripId} started at 4.50 mi on Node 1 and Node ${fragment.slice(-1)}.`);

    const transactions = await withSession('node1', (central) =>
      withSession(fragment, async (owner) => {
        // Both SQL transactions are open before the writers request the app's lock.
        for (const conn of [central, owner]) {
          await conn.query(ISOLATION_SQL[isolationLevel]);
          await conn.beginTransaction();
        }
        steps.push(`Both write transactions opened at ${isolationLevel}.`);

        const results = await Promise.allSettled([
          lockedWrite('T1', central, 'node1', 'UPDATE', '4.50', firstDistance),
          lockedWrite('T2', owner, fragment, writeOperation, firstDistance, finalDistance),
        ]);
        for (const result of results) {
          if (result.status === 'rejected') throw result.reason;
        }
        return results.map((result) => result.value);
      }),
    );

    const consistency = await verifyTripConsistency(tripId, fragment);
    if (!transactions[1].waited || !consistency.isConsistent ||
        (consistency.centralRow?.trip_distance ?? null) !== finalDistance ||
        (consistency.fragmentRow?.trip_distance ?? null) !== finalDistance) {
      throw new ExperimentError(`Case 3 did not confirm the expected result for trip ${tripId}.`);
    }
    steps.push(finalDistance === null
      ? 'The trip is absent from both copies.'
      : `Both copies finished at ${finalDistance} mi.`);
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
    try {
      await ownerPool.execute(`DELETE FROM taxi_trips WHERE trip_id = ${ID_PARAM}`, [tripId]);
      await waitForReplica(centralPool, tripId, null);
      steps.push('The temporary trip was removed from the fragment and Node 1.');
    } catch (error) {
      throw new ExperimentError(`Could not confirm cleanup of demo trip ${tripId} on ${fragment} and Node 1.`, { cause: error });
    }
  }
}
