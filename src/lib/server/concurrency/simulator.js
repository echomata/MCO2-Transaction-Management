import { getNodePool } from '../database/nodes.js';
import { replicateTripWrite } from '../replication/replicator.js';
import { rowLockManager } from './lockManager.js';
import { getTargetFragment, getTripLockKey, ISOLATION_SQL, roundDistance } from '../database/config.js';

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

const SELECT_TRIP_FOR_UPDATE_SQL = `
  SELECT tpep_pickup_datetime, tpep_dropoff_datetime, PULocationID, DOLocationID, trip_distance
  FROM taxi_trips
  WHERE tpep_pickup_datetime = ?
    AND tpep_dropoff_datetime = ?
    AND PULocationID = ?
    AND DOLocationID = ?
  LIMIT 1
  FOR UPDATE
`;

export async function runCase3ConcurrentWrites({ isolationLevel, tripKey, writeOperation = 'UPDATE' }) {
  const fragmentNode = getTargetFragment(tripKey.tpep_pickup_datetime);
  const lockKey = getTripLockKey(tripKey);
  const keyParams = [
    tripKey.tpep_pickup_datetime,
    tripKey.tpep_dropoff_datetime,
    tripKey.PULocationID,
    tripKey.DOLocationID,
  ];

  const lockedWrite = async (txId, sourceNode, targetNode, delta, startDelayMs, op) => {
    if (startDelayMs > 0) await sleep(startDelayMs);
    await rowLockManager.acquire(lockKey, txId, 'X');

    const conn = await getNodePool(sourceNode).getConnection();
    let updatedTrip = null;
    try {
      await conn.query(ISOLATION_SQL[isolationLevel]);
      await conn.beginTransaction();

      const [rows] = await conn.execute(SELECT_TRIP_FOR_UPDATE_SQL, keyParams);
      const current = rows[0];
      if (!current) {
        await conn.commit();
        return { txId, sourceNode, status: 'SKIPPED' };
      }

      await sleep(50);

      if (op === 'DELETE') {
        await conn.execute(
          `DELETE FROM taxi_trips
           WHERE tpep_pickup_datetime = ? AND tpep_dropoff_datetime = ? AND PULocationID = ? AND DOLocationID = ?
           LIMIT 1`,
          keyParams,
        );
        updatedTrip = current;
      } else {
        updatedTrip = { ...current, trip_distance: roundDistance(Number(current.trip_distance) + delta) };
        await conn.execute(
          `UPDATE taxi_trips SET trip_distance = ?
           WHERE tpep_pickup_datetime = ? AND tpep_dropoff_datetime = ? AND PULocationID = ? AND DOLocationID = ?
           LIMIT 1`,
          [updatedTrip.trip_distance, ...keyParams],
        );
      }

      await conn.commit();
      await replicateTripWrite({ targetNode, operation: op, trip: updatedTrip });
      return { txId, sourceNode, updatedTrip, status: 'COMMITTED' };
    } catch (err) {
      await conn.rollback();
      throw err;
    } finally {
      conn.release();
      rowLockManager.releaseAll(txId);
    }
  };

  return Promise.all([
    lockedWrite('T1', 'node1', fragmentNode, 0.25, 0, 'UPDATE'),
    lockedWrite('T2', fragmentNode, 'node1', 0.5, 20, writeOperation),
  ]);
}
