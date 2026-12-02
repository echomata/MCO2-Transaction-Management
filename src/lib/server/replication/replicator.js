import { getNodePool } from '../database/node.js';
import { formatDistance, ID_PARAM } from '../database/config.js';

export async function upsertTripOnConnection(conn, trip) {
  await conn.execute(
    `INSERT INTO taxi_trips
      (trip_id, tpep_pickup_datetime, tpep_dropoff_datetime, PULocationID, DOLocationID, trip_distance)
     VALUES (${ID_PARAM}, ?, ?, ?, ?, ?)
     ON DUPLICATE KEY UPDATE
      tpep_pickup_datetime = VALUES(tpep_pickup_datetime),
      tpep_dropoff_datetime = VALUES(tpep_dropoff_datetime),
      PULocationID = VALUES(PULocationID),
      DOLocationID = VALUES(DOLocationID),
      trip_distance = VALUES(trip_distance)`,
    [
      String(trip.trip_id),
      trip.tpep_pickup_datetime,
      trip.tpep_dropoff_datetime,
      Number(trip.PULocationID),
      Number(trip.DOLocationID),
      formatDistance(trip.trip_distance),
    ],
  );
}

export async function replicateTripWrite({ targetNode, operation, trip }) {
  // BUG in Commit 06: Always writes directly to targetNode even when native MySQL binlog
  // replication is already streaming Node 2/3 -> Node 1 (can race with binlog replay).
  const conn = await getNodePool(targetNode).getConnection();
  try {
    await conn.beginTransaction();

    if (operation === 'DELETE') {
      await conn.execute(`DELETE FROM taxi_trips WHERE trip_id = ${ID_PARAM}`, [
        String(trip.trip_id),
      ]);
    } else {
      await upsertTripOnConnection(conn, trip);
    }

    await conn.commit();
    return { targetNode, mode: 'app-level' };
  } catch (err) {
    await conn.rollback();
    throw err;
  } finally {
    conn.release();
  }
}
