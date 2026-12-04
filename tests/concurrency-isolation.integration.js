import assert from 'node:assert/strict';
import { after, before, test } from 'node:test';
import { FRAGMENT_SAMPLE_DATES, generateExperimentTripId, ID_PARAM, ISOLATION_SQL } from '../src/lib/server/database/config.js';
import { closeAllPools, getNodePool } from '../src/lib/server/database/node.js';
import { waitForReplica, withSession } from '../src/lib/server/concurrency/read-cases.js';
import { runCase3ConcurrentWrites } from '../src/lib/server/concurrency/simulator.js';

before(() => {
  assert.equal(process.env.MYSQL_DATABASE, 'mco2_lab', 'Use the disposable mco2_lab database.');
  for (const node of [1, 2, 3]) {
    assert.equal(process.env[`MYSQL_NODE${node}_HOST`], '127.0.0.1', 'Use a local test cluster.');
  }
});
after(closeAllPools);

const initial = '4.50';
const updated = '5.50';
const readSql = `SELECT trip_distance FROM taxi_trips WHERE trip_id = ${ID_PARAM}`;
const updateSql = `UPDATE taxi_trips SET trip_distance = ? WHERE trip_id = ${ID_PARAM}`;
const outcomes = {
  'READ UNCOMMITTED': [updated, updated],
  'READ COMMITTED': [initial, updated],
  'REPEATABLE READ': [initial, initial],
  SERIALIZABLE: ['ER_LOCK_WAIT_TIMEOUT', updated],
};

async function readDistance(connection, tripId) {
  const [[row]] = await connection.execute(readSql, [tripId]);
  return row.trip_distance;
}

for (const [level, [expectedDuring, expectedAfter]] of Object.entries(outcomes)) {
  for (const [index, fragment] of ['node2', 'node3', 'node2'].entries()) {
    test(`Read/write isolation, ${level}, run ${index + 1}, ${fragment}`, async (t) => {
      const tripId = generateExperimentTripId();
      const owner = getNodePool(fragment);
      const central = getNodePool('node1');
      const day = FRAGMENT_SAMPLE_DATES[fragment];
      await owner.execute(
        `INSERT INTO taxi_trips (trip_id, tpep_pickup_datetime, tpep_dropoff_datetime,
          PULocationID, DOLocationID, trip_distance) VALUES (${ID_PARAM}, ?, ?, 1, 2, ?)`,
        [tripId, day + ' 10:00:00', day + ' 10:15:00', initial],
      );
      try {
        await waitForReplica(central, tripId, initial);
        await withSession(fragment, (writer) => withSession(fragment, async (reader) => {
          await writer.beginTransaction();
          await writer.execute(updateSql, [updated, tripId]);
          await reader.query(ISOLATION_SQL[level]);
          await reader.query('SET SESSION innodb_lock_wait_timeout = 1');
          await reader.beginTransaction();

          const startedAt = performance.now();
          let during;
          try {
            during = await readDistance(reader, tripId);
          } catch (error) {
            if (error.code !== 'ER_LOCK_WAIT_TIMEOUT') throw error;
            during = error.code;
          }
          const elapsedMs = (performance.now() - startedAt).toFixed(1);
          const centralBefore = await readDistance(central, tripId);
          await writer.commit();
          const afterCommit = await readDistance(reader, tripId);
          await reader.commit();
          const freshRead = await readDistance(reader, tripId);
          const centralAfter = await waitForReplica(central, tripId, updated);

          t.diagnostic(`Trip ${tripId}: expected ${expectedDuring} during write and ${expectedAfter} after commit in the same reader transaction.`);
          t.diagnostic(`Observed ${during} (${elapsedMs} ms) during write, ${afterCommit} after commit, and ${freshRead} in a fresh transaction. Node 1: ${centralBefore} before commit, ${centralAfter} after replication.`);
          assert.equal(during, expectedDuring);
          assert.equal(afterCommit, expectedAfter);
          assert.equal(freshRead, updated);
          assert.equal(centralBefore, initial);
        }));
      } finally {
        await owner.execute(`DELETE FROM taxi_trips WHERE trip_id = ${ID_PARAM}`, [tripId]);
        await waitForReplica(central, tripId, null);
      }
    });

    test(`Application Case 3, ${level}, run ${index + 1}, ${fragment}`, async (t) => {
      const result = await runCase3ConcurrentWrites({ fragment, isolationLevel: level });
      t.diagnostic(`Trip ${result.id}; expected both copies at 7.50 mi and the second writer to wait. Runner duration ${result.durationMs} ms.`);
      result.steps.forEach((step) => t.diagnostic(step));
      assert.equal(result.transactions[1].waited, true);
      assert.equal(result.consistency.centralRow?.trip_distance, '7.50');
      assert.equal(result.consistency.fragmentRow?.trip_distance, '7.50');
    });
  }
}
