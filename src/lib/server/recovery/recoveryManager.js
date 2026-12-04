import { getNodePool, getNodeStatuses, setNodeOnline } from '../database/node.js';
import { waitForReplica } from '../concurrency/read-cases.js';
import {
  appendReplicationLog,
  getPendingReplicationLogs,
  markReplicationLogApplied,
  upsertTripOnConnection,
} from '../replication/replicator.js';
import { verifyTripConsistency } from '../concurrency/simulator.js';
import {
  formatDistance,
  FRAGMENT_SAMPLE_DATES,
  generateExperimentTripId,
  ID_PARAM,
  isValidTripId,
} from '../database/config.js';

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
const localRecoveryTxPrefix = 'S4-C1-local-';

const SELECT_BY_ID_SQL = `
  SELECT CAST(trip_id AS CHAR) AS trip_id, tpep_pickup_datetime, tpep_dropoff_datetime,
         PULocationID, DOLocationID, trip_distance
  FROM taxi_trips
  WHERE trip_id = ${ID_PARAM}
`;

async function commitTripLocally(nodeId, trip) {
  const conn = await getNodePool(nodeId).getConnection();
  try {
    await conn.beginTransaction();
    await upsertTripOnConnection(conn, trip);
    await conn.commit();
  } catch (err) {
    await conn.rollback();
    throw err;
  } finally {
    conn.release();
  }
}

async function commitFragmentRecoveryWrite(fragment, operation, trip) {
  try {
    const [resultSets] = await getNodePool(fragment).query('CALL commit_recovery_write(?, ?, ?, ?)', [
      `${localRecoveryTxPrefix}${Date.now()}`,
      fragment,
      operation,
      JSON.stringify(trip),
    ]);
    return resultSets[0][0].lsn;
  } catch (error) {
    if (error.code === 'ER_SP_DOES_NOT_EXIST' || error.code === 'ER_PROCACCESS_DENIED_ERROR') {
      throw new Error(`The recovery write routine is unavailable on ${fragment}. Install database/schema/03_recovery_local_write.sql.`, { cause: error });
    }
    throw error;
  }
}

async function replayPendingLog(logHostNode, targetNode, record, steps) {
  const { entries: pending, storageMode } = await getPendingReplicationLogs(
    logHostNode,
    targetNode,
    'ASC',
  );
  if (pending.length === 0) return { replayedCount: 0, lastTrip: null, storageMode };

  let lastTrip = null;
  const targetConn = await getNodePool(targetNode).getConnection();
  try {
    await targetConn.beginTransaction();
    for (const entry of pending) {
      const trip =
        typeof entry.payload_json === 'string'
          ? JSON.parse(entry.payload_json)
          : entry.payload_json;
      lastTrip = trip;

      if (targetNode !== 'node1' && entry.operation === 'INSERT') {
        await targetConn.commit();
        try {
          await targetConn.query('CALL replay_recovery_insert(?, ?)', [targetNode, JSON.stringify(trip)]);
        } catch (error) {
          if (error.code === 'ER_SP_DOES_NOT_EXIST' || error.code === 'ER_PROCACCESS_DENIED_ERROR') {
            throw new Error(`The recovery insert routine is unavailable on ${targetNode}. Install database/schema/04_recovery_replay_insert.sql.`, { cause: error });
          }
          throw error;
        }
        await targetConn.beginTransaction();
      } else if (entry.operation === 'DELETE') {
        await targetConn.execute(`DELETE FROM taxi_trips WHERE trip_id = ${ID_PARAM}`, [
          String(trip.trip_id),
        ]);
      } else {
        await upsertTripOnConnection(targetConn, trip);
      }

      const detail = `Replayed LSN #${entry.lsn} (${entry.operation}) for trip ${trip.trip_id} onto ${targetNode} (distance=${trip.trip_distance} mi).`;
      record('REC', targetNode, `REPLAY ${entry.operation}`, `LSN #${entry.lsn} APPLIED`, detail);
      steps.push(detail);
    }
    await targetConn.commit();
  } catch (err) {
    await targetConn.rollback();
    throw err;
  } finally {
    targetConn.release();
  }

  for (const entry of pending) {
    if (targetNode === 'node1' && entry.tx_id.startsWith(localRecoveryTxPrefix)) {
      await getNodePool(logHostNode).query('CALL mark_recovery_write_applied(?, ?)', [
        entry.lsn,
        entry.source_node,
      ]);
    } else {
      await markReplicationLogApplied(logHostNode, entry);
    }
  }

  return { replayedCount: pending.length, lastTrip, storageMode };
}

async function buildSampleTrip(queryNode, targetFragment, writeOperation, tripId) {
  const hasTripId = tripId && isValidTripId(tripId);
  let existing;
  if (writeOperation === 'INSERT' || !hasTripId) {
    const day = FRAGMENT_SAMPLE_DATES[targetFragment];
    existing = {
      trip_id: hasTripId ? tripId : generateExperimentTripId(),
      tpep_pickup_datetime: `${day} 12:00:00.000000`,
      tpep_dropoff_datetime: `${day} 12:18:00.000000`,
      PULocationID: targetFragment === 'node2' ? 132 : 237,
      DOLocationID: targetFragment === 'node2' ? 236 : 161,
      trip_distance: '4.25',
    };
    if (writeOperation === 'INSERT') return existing;

    existing.trip_distance = '4.50';
    await upsertTripOnConnection(getNodePool(targetFragment), existing);
    await waitForReplica(getNodePool('node1'), existing.trip_id, existing.trip_distance);
  } else {
    const [[trip]] = await getNodePool(queryNode).query({
      sql: SELECT_BY_ID_SQL,
      values: [tripId],
      timeout: 10000,
    });
    existing = trip;
  }
  if (!existing) throw new Error(`No taxi_trips row found on ${queryNode} for UPDATE.`);
  return {
    ...existing,
    trip_distance: formatDistance(Number(existing.trip_distance) + 0.75),
  };
}

async function safeVerifyConsistency(tripId, targetFragment) {
  if (!tripId) return null;
  try {
    return await verifyTripConsistency(tripId, targetFragment);
  } catch {
    // Expected if a node's MySQL daemon is genuinely stopped during Case 1 or Case 3.
    return {
      isConsistent: false,
      rowMatches: false,
      owningFragment: targetFragment,
      nodeUnavailable: true,
      checkedAt: new Date().toISOString(),
    };
  }
}

export async function runFailureRecoverySimulation({
  caseNumber,
  targetFragment = 'node2',
  writeOperation = 'UPDATE',
  tripId,
}) {
  if (![1, 2, 3, 4].includes(caseNumber)) {
    throw new Error('caseNumber must be 1, 2, 3, or 4.');
  }
  if (!Object.hasOwn(FRAGMENT_SAMPLE_DATES, targetFragment)) {
    throw new Error('targetFragment must be node2 or node3.');
  }

  const start = Date.now();
  const trace = [];
  const steps = [];
  let step = 0;
  let replayedCount = 0;
  let logStorageMode = 'mysql';
  let verifiedTripId = tripId && isValidTripId(tripId) ? tripId : null;

  const record = (txId, nodeId, action, lockState, detail) => {
    trace.push({
      step: ++step,
      offsetMs: Date.now() - start,
      txId,
      nodeId,
      action,
      lockState,
      detail,
    });
  };

  if (caseNumber === 1) {
    const trip = await buildSampleTrip(targetFragment, targetFragment, writeOperation, tripId);
    verifiedTripId = trip.trip_id;

    setNodeOnline(targetFragment, true);
    setNodeOnline('node1', false);
    record('SYS', 'node1', 'NODE CRASH', 'OFFLINE', 'Central Node (node1) crashed during replication.');
    steps.push('Simulated Central Node (node1) crash during Fragment -> Central replication.');

    const writeTx = async () => {
      const lsn = await commitFragmentRecoveryWrite(targetFragment, writeOperation, trip);
      record(
        'T1',
        targetFragment,
        `COMMIT ${writeOperation}`,
        'LOCAL DURABLE',
        `Committed trip ${trip.trip_id} (${trip.trip_distance} mi) on ${targetFragment}.`,
      );
      steps.push(
        `T1 committed ${writeOperation} for trip ${trip.trip_id} (${trip.trip_distance} mi) locally on ${targetFragment}.`,
      );
      record('T1', 'node1', 'REPLICATE ATTEMPT', 'WRITE DEFERRED', 'The simulated outage defers the write to application replay.');
      record(
        'T1',
        targetFragment,
        'QUEUE LOG',
        `LSN #${lsn} PENDING`,
        'Queued missed write for Central Node recovery.',
      );
      steps.push(`Queued LSN #${lsn} on ${targetFragment} in the same commit. The demo write bypassed native replication.`);
    };

    const shieldedReadTx = async (committed) => {
      record('T2', 'node1', 'READ FAILOVER', 'SHIELDED', `Rerouted read from offline node1 -> ${targetFragment}.`);
      await committed;
      const [rows] = await getNodePool(targetFragment).query({
        sql: SELECT_BY_ID_SQL,
        values: [trip.trip_id],
        timeout: 7000,
      });
      const dist = rows[0]?.trip_distance ?? 'NULL';
      record('T2', targetFragment, 'READ SERVED', 'ONLINE', `Served ${dist} mi from ${targetFragment}.`);
      steps.push(`Concurrent reader T2 was shielded from node1 outage and read ${dist} mi from ${targetFragment}.`);
    };

    const committed = writeTx();
    await Promise.all([committed, shieldedReadTx(committed)]);
  } else if (caseNumber === 2) {
    setNodeOnline('node1', true);
    record('REC', 'node1', 'NODE ONLINE', 'RECOVERING', 'Central Node (node1) rejoined; replaying pending logs in LSN ASC order.');
    steps.push('Central Node (node1) came back online; replaying pending writes from fragments in LSN ASC order.');

    const r2 = await replayPendingLog('node2', 'node1', record, steps);
    const r3 = await replayPendingLog('node3', 'node1', record, steps);
    replayedCount = r2.replayedCount + r3.replayedCount;
    logStorageMode =
      r2.storageMode === 'memory_fallback' || r3.storageMode === 'memory_fallback'
        ? 'memory_fallback'
        : 'mysql';
    verifiedTripId = r3.lastTrip?.trip_id ?? r2.lastTrip?.trip_id ?? verifiedTripId;

    if (replayedCount === 0) {
      steps.push('No pending writes were waiting for node1 (run Case 1 first to queue missed writes).');
    } else {
      steps.push(`Central Node recovery applied ${replayedCount} missed write(s) and marked them APPLIED.`);
    }
  } else if (caseNumber === 3) {
    const trip = await buildSampleTrip('node1', targetFragment, writeOperation, tripId);
    verifiedTripId = trip.trip_id;

    setNodeOnline('node1', true);
    setNodeOnline(targetFragment, false);
    record('SYS', targetFragment, 'NODE CRASH', 'OFFLINE', `${targetFragment} crashed during Central -> Fragment replication.`);
    steps.push(`Simulated ${targetFragment} crash during Central -> Fragment replication.`);

    const writeTx = async () => {
      await commitTripLocally('node1', trip);
      record(
        'T1',
        'node1',
        `COMMIT ${writeOperation}`,
        'LOCAL DURABLE',
        `Committed trip ${trip.trip_id} (${trip.trip_distance} mi) on node1.`,
      );
      steps.push(
        `T1 committed ${writeOperation} for trip ${trip.trip_id} (${trip.trip_distance} mi) locally on node1.`,
      );
      await sleep(35);
      record('T1', targetFragment, 'REPLICATE ATTEMPT', 'WRITE FAILED', `Connection refused: ${targetFragment} is OFFLINE.`);
      const lsn = await appendReplicationLog({
        logHostNode: 'node1',
        txId: `S4-C3-${Date.now()}`,
        sourceNode: 'node1',
        targetNode: targetFragment,
        operation: writeOperation,
        trip,
        status: 'PENDING',
      });
      record(
        'T1',
        'node1',
        'QUEUE LOG',
        `LSN #${lsn} PENDING`,
        `Queued missed write for ${targetFragment} recovery.`,
      );
      steps.push(`Replication to offline ${targetFragment} failed; queued LSN #${lsn} as PENDING on node1.`);
    };

    const shieldedReadTx = async () => {
      await sleep(45);
      record('T2', targetFragment, 'READ FAILOVER', 'SHIELDED', `Rerouted read from offline ${targetFragment} -> node1.`);
      const [rows] = await getNodePool('node1').query({
        sql: SELECT_BY_ID_SQL,
        values: [trip.trip_id],
        timeout: 7000,
      });
      const dist = rows[0]?.trip_distance ?? 'NULL';
      record('T2', 'node1', 'READ SERVED', 'ONLINE', `Served ${dist} mi from node1.`);
      steps.push(`Concurrent reader T2 was shielded from ${targetFragment} outage and read ${dist} mi from node1.`);
    };

    await Promise.all([writeTx(), shieldedReadTx()]);
  } else {
    setNodeOnline(targetFragment, true);
    record('REC', targetFragment, 'NODE ONLINE', 'RECOVERING', `${targetFragment} rejoined; replaying pending logs from node1 in LSN ASC order.`);
    steps.push(`${targetFragment} came back online; replaying pending writes from node1 in LSN ASC order.`);

    const res = await replayPendingLog('node1', targetFragment, record, steps);
    replayedCount = res.replayedCount;
    logStorageMode = res.storageMode;
    verifiedTripId = res.lastTrip?.trip_id ?? verifiedTripId;

    if (replayedCount === 0) {
      steps.push(`No pending writes were waiting for ${targetFragment} (run Case 3 first to queue missed writes).`);
    } else {
      steps.push(`${targetFragment} recovery applied ${replayedCount} missed write(s) and marked them APPLIED.`);
    }
  }

  return {
    caseNumber,
    id: verifiedTripId,
    targetFragment,
    writeOperation,
    replayedCount,
    logStorageMode,
    durationMs: Date.now() - start,
    nodeOnlineAfter: getNodeStatuses(),
    trace,
    steps,
    consistency: await safeVerifyConsistency(verifiedTripId, targetFragment),
  };
}
