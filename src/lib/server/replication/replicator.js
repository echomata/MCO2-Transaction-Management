import { getNodePool } from '../database/nodes.js';

export async function replicateTripWrite({ targetNode, operation, trip }) {
  const conn = await getNodePool(targetNode).getConnection();
  try {
    await conn.beginTransaction();

    if (operation === 'DELETE') {
      await conn.execute(
        `DELETE FROM taxi_trips
         WHERE tpep_pickup_datetime = ?
           AND tpep_dropoff_datetime = ?
           AND PULocationID = ?
           AND DOLocationID = ?
         LIMIT 1`,
        [
          trip.tpep_pickup_datetime,
          trip.tpep_dropoff_datetime,
          trip.PULocationID,
          trip.DOLocationID,
        ],
      );
    } else {
      await conn.execute(
        `INSERT INTO taxi_trips
          (tpep_pickup_datetime, tpep_dropoff_datetime, PULocationID, DOLocationID, trip_distance)
         VALUES (?, ?, ?, ?, ?)`,
        [
          trip.tpep_pickup_datetime,
          trip.tpep_dropoff_datetime,
          trip.PULocationID,
          trip.DOLocationID,
          trip.trip_distance,
        ],
      );
    }

    await conn.commit();
    return { targetNode };
  } catch (err) {
    await conn.rollback();
    throw err;
  } finally {
    conn.release();
  }
}
