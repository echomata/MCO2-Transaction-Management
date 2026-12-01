import { getNodePool } from '../database/nodes.js';
import { replicateTripWrite } from '../replication/replicator.js';
import { getTargetFragment, ISOLATION_SQL, roundDistance } from '../database/config.js';

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

const SELECT_TRIP_SQL = `
  SELECT tpep_pickup_datetime, tpep_dropoff_datetime, PULocationID, DOLocationID, trip_distance
  FROM taxi_trips
  WHERE tpep_pickup_datetime = ?
    AND tpep_dropoff_datetime = ?
    AND PULocationID = ?
    AND DOLocationID = ?
  LIMIT 1
`;

const UPDATE_DISTANCE_SQL = `
  UPDATE taxi_trips
  SET trip_distance = ?
  WHERE tpep_pickup_datetime = ?
    AND tpep_dropoff_datetime = ?
    AND PULocationID = ?
    AND DOLocationID = ?
  LIMIT 1
`;

export async function runCase2WriteAndRead({ isolationLevel, tripKey }) {
  const fragmentNode = getTargetFragment(tripKey.tpep_pickup_datetime);
  const keyParams = [
    tripKey.tpep_pickup_datetime,
    tripKey.tpep_dropoff_datetime,
    tripKey.PULocationID,
    tripKey.DOLocationID,
  ];

  const tx1Writer = async () => {
    const conn = await getNodePool(fragmentNode).getConnection();
    let updatedTrip;
    try {
      await conn.query(ISOLATION_SQL[isolationLevel]);
      await conn.beginTransaction();

      const [rows] = await conn.execute(`${SELECT_TRIP_SQL} FOR UPDATE`, keyParams);
      const current = rows[0];
      if (!current) throw new Error('Target trip not found on fragment node.');

      updatedTrip = {
        ...current,
        trip_distance: roundDistance(Number(current.trip_distance) + 0.5),
      };
      await conn.execute(UPDATE_DISTANCE_SQL, [updatedTrip.trip_distance, ...keyParams]);
      await sleep(90);
      await conn.commit();
    } catch (err) {
      await conn.rollback();
      throw err;
    } finally {
      conn.release();
    }

    await replicateTripWrite({ targetNode: 'node1', operation: 'UPDATE', trip: updatedTrip });
    return { txId: 'T1', nodeId: fragmentNode, updatedTrip };
  };

  const tx2Reader = async () => {
    await sleep(30);
    const conn = await getNodePool('node1').getConnection();
    try {
      await conn.query(ISOLATION_SQL[isolationLevel]);
      await conn.beginTransaction();
      const [r1] = await conn.execute(SELECT_TRIP_SQL, keyParams);
      await sleep(110);
      const [r2] = await conn.execute(SELECT_TRIP_SQL, keyParams);
      await conn.commit();
      return { txId: 'T2', nodeId: 'node1', readFirst: r1[0] ?? null, readSecond: r2[0] ?? null };
    } catch (err) {
      await conn.rollback();
      throw err;
    } finally {
      conn.release();
    }
  };

  return Promise.all([tx1Writer(), tx2Reader()]);
}
