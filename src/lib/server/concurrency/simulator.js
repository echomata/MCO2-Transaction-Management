import { getNodePool } from '../database/nodes.js';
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

export async function runConcurrencySimulation({ caseNumber, isolationLevel, tripKey }) {
  if (!ISOLATION_SQL[isolationLevel]) {
    throw new Error(`Unsupported isolation level: ${isolationLevel}`);
  }

  const fragmentNode = getTargetFragment(tripKey.tpep_pickup_datetime);
  const keyParams = [
    tripKey.tpep_pickup_datetime,
    tripKey.tpep_dropoff_datetime,
    tripKey.PULocationID,
    tripKey.DOLocationID,
  ];

  const start = Date.now();
  const trace = [];
  let step = 0;
  const record = (txId, nodeId, action, detail) => {
    trace.push({ step: ++step, offsetMs: Date.now() - start, txId, nodeId, action, detail });
  };

  if (caseNumber === 1) {
    const readTx = async (txId, nodeId, delayMs) => {
      if (delayMs > 0) await sleep(delayMs);
      const conn = await getNodePool(nodeId).getConnection();
      await conn.query(ISOLATION_SQL[isolationLevel]);
      await conn.beginTransaction();
      record(txId, nodeId, 'BEGIN', `Concurrent read on ${nodeId}`);

      const [r1] = await conn.execute(SELECT_TRIP_SQL, keyParams);
      await sleep(70);
      const [r2] = await conn.execute(SELECT_TRIP_SQL, keyParams);

      await conn.commit();
      conn.release();
      return { txId, nodeId, readFirst: r1[0] ?? null, readSecond: r2[0] ?? null };
    };

    // FIX from Commit 01: Parallel execution + dynamic fragment routing
    const transactions = await Promise.all([
      readTx('T1', 'node1', 0),
      readTx('T2', fragmentNode, 20),
    ]);
    return { caseNumber, isolationLevel, fragmentNode, transactions, trace };
  }

  if (caseNumber === 2) {
    const tx1Writer = async () => {
      // BUG: Missing try/catch/finally -> leaks pool connection if query fails!
      const conn = await getNodePool(fragmentNode).getConnection();
      await conn.query(ISOLATION_SQL[isolationLevel]);
      await conn.beginTransaction();
      record('T1', fragmentNode, 'BEGIN', `Updating trip_distance on ${fragmentNode}`);

      const [rows] = await conn.execute(`${SELECT_TRIP_SQL} FOR UPDATE`, keyParams);
      const current = rows[0];
      if (!current) throw new Error('Target trip not found on fragment node.');

      const nextDistance = roundDistance(Number(current.trip_distance) + 0.5);
      await conn.execute(UPDATE_DISTANCE_SQL, [nextDistance, ...keyParams]);
      await sleep(90);
      await conn.commit();
      conn.release();

      await getNodePool('node1').execute(UPDATE_DISTANCE_SQL, [nextDistance, ...keyParams]);
      record('T1', 'node1', 'REPLICATE', `Replicated trip_distance=${nextDistance} to Node 1`);
      return { txId: 'T1', nodeId: fragmentNode, writtenDistance: nextDistance };
    };

    const tx2Reader = async () => {
      await sleep(30);
      const conn = await getNodePool('node1').getConnection();
      await conn.query(ISOLATION_SQL[isolationLevel]);
      await conn.beginTransaction();
      const [r1] = await conn.execute(SELECT_TRIP_SQL, keyParams);
      await sleep(110);
      const [r2] = await conn.execute(SELECT_TRIP_SQL, keyParams);
      await conn.commit();
      conn.release();
      return { txId: 'T2', nodeId: 'node1', readFirst: r1[0] ?? null, readSecond: r2[0] ?? null };
    };

    const transactions = await Promise.all([tx1Writer(), tx2Reader()]);
    return { caseNumber, isolationLevel, fragmentNode, transactions, trace };
  }

  throw new Error('Case 3 will be added in Commit 04.');
}
