import { getNodePool } from '../database/node.js';
import { formatDistance, ID_PARAM } from '../database/config.js';

// Fallback in-memory queue used ONLY if the DB owner has not yet run database/schema/02_replication_log.sql
const memoryReplicationLog = {
  node1: [],
  node2: [],
  node3: [],
};
let memoryLsnSeq = 1;

function isMissingLogTableError(err) {
  return err?.code === 'ER_NO_SUCH_TABLE' || err?.code === 'ER_TABLEACCESS_DENIED_ERROR';
}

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
  // Use this for the Node 1 → fragment direction. Fragment changes reach Node 1 through MySQL.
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

export async function appendReplicationLog({
  logHostNode,
  txId,
  sourceNode,
  targetNode,
  operation,
  trip,
  status,
}) {
  const tripId = String(trip.trip_id);
  try {
    const [res] = await getNodePool(logHostNode).execute(
      `INSERT INTO replication_log
        (tx_id, source_node, target_node, operation, trip_id, payload_json, status, applied_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
      [
        txId,
        sourceNode,
        targetNode,
        operation,
        tripId,
        JSON.stringify(trip),
        status,
        status === 'APPLIED' ? new Date() : null,
      ],
    );
    return Number(res.insertId);
  } catch (err) {
    if (!isMissingLogTableError(err)) throw err;
    const lsn = memoryLsnSeq++;
    memoryReplicationLog[logHostNode].push({
      lsn,
      tx_id: txId,
      source_node: sourceNode,
      target_node: targetNode,
      operation,
      trip_id: tripId,
      payload_json: JSON.stringify(trip),
      status,
      applied_at: status === 'APPLIED' ? new Date().toISOString() : null,
    });
    return lsn;
  }
}

export async function getPendingReplicationLogs(logHostNode, targetNode, order = 'ASC') {
  const safeOrder = order === 'DESC' ? 'DESC' : 'ASC';
  try {
    const [rows] = await getNodePool(logHostNode).execute(
      `SELECT lsn, tx_id, source_node, target_node, operation, trip_id, payload_json
       FROM replication_log
       WHERE source_node = ? AND target_node = ? AND status = 'PENDING'
       ORDER BY lsn ${safeOrder}`,
      [logHostNode, targetNode],
    );
    return { entries: rows, storageMode: 'mysql' };
  } catch (err) {
    if (!isMissingLogTableError(err)) throw err;
    const entries = memoryReplicationLog[logHostNode]
      .filter((row) => row.source_node === logHostNode && row.target_node === targetNode && row.status === 'PENDING')
      .sort((a, b) => (safeOrder === 'DESC' ? b.lsn - a.lsn : a.lsn - b.lsn));
    return { entries, storageMode: 'memory_fallback' };
  }
}

export async function markReplicationLogApplied(logHostNode, { lsn, source_node: sourceNode }) {
  try {
    await getNodePool(logHostNode).execute(
      `UPDATE replication_log
       SET status = 'APPLIED', applied_at = NOW()
       WHERE lsn = ? AND source_node = ? AND status = 'PENDING'`,
      [lsn, sourceNode],
    );
  } catch (err) {
    if (!isMissingLogTableError(err)) throw err;
    const entry = memoryReplicationLog[logHostNode].find(
      (row) => row.lsn === lsn && row.source_node === sourceNode && row.status === 'PENDING',
    );
    if (entry) {
      entry.status = 'APPLIED';
      entry.applied_at = new Date().toISOString();
    }
  }
}
