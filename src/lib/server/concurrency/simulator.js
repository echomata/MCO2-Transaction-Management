import { getNodePool } from '../database/nodes.js';
import { ISOLATION_SQL } from '../database/config.js';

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

export async function runConcurrencySimulation({ caseNumber, isolationLevel, tripKey }) {
  if (!ISOLATION_SQL[isolationLevel]) {
    throw new Error(`Unsupported isolation level: ${isolationLevel}`);
  }
  if (caseNumber !== 1) {
    throw new Error('Only Case 1 is implemented in Commit 01.');
  }

  const start = Date.now();
  const trace = [];
  let step = 0;
  const record = (txId, nodeId, action, detail) => {
    trace.push({ step: ++step, offsetMs: Date.now() - start, txId, nodeId, action, detail });
  };

  const keyParams = [
    tripKey.tpep_pickup_datetime,
    tripKey.tpep_dropoff_datetime,
    tripKey.PULocationID,
    tripKey.DOLocationID,
  ];

  const runReadTx = async (txId, nodeId) => {
    const conn = await getNodePool(nodeId).getConnection();
    await conn.query(ISOLATION_SQL[isolationLevel]);
    await conn.beginTransaction();
    record(txId, nodeId, 'BEGIN', `Reading taxi_trips row on ${nodeId}`);

    const [r1] = await conn.execute(SELECT_TRIP_SQL, keyParams);
    await sleep(60);
    const [r2] = await conn.execute(SELECT_TRIP_SQL, keyParams);

    await conn.commit();
    conn.release();
    record(txId, nodeId, 'COMMIT', `distance=${r2[0]?.trip_distance ?? 'NULL'}`);
    return { txId, nodeId, readFirst: r1[0] ?? null, readSecond: r2[0] ?? null };
  };

  const t1 = await runReadTx('T1', 'node1');
  const t2 = await runReadTx('T2', 'node2');

  return { caseNumber, isolationLevel, transactions: [t1, t2], trace };
}
