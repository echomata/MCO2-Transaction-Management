import assert from 'node:assert/strict';
import { after, before, test } from 'node:test';
import { setTimeout as delay } from 'node:timers/promises';
import { waitForReplica } from '../../src/lib/server/concurrency/read-cases.js';
import {
  FRAGMENT_SAMPLE_DATES,
  generateExperimentTripId,
  ID_PARAM,
} from '../../src/lib/server/database/config.js';
import { closeAllPools, getNodePool } from '../../src/lib/server/database/node.js';
import { runFailureRecoverySimulation } from '../../src/lib/server/recovery/recoveryManager.js';
import { getPendingReplicationLogs } from '../../src/lib/server/replication/replicator.js';

const initialDistance = '4.50';
const updatedDistance = '5.25';
const fragments = ['node2', 'node3', 'node2'];
const logRoutes = [['node2', 'node1'], ['node3', 'node1'], ['node1', 'node2'], ['node1', 'node3']];
const logModes = new Map();

before(async () => {
  for (const [source, destination] of logRoutes) {
    const { entries, storageMode } = await getPendingReplicationLogs(source, destination);
    logModes.set(source, storageMode);
    assert.equal(entries.length, 0, `Existing pending writes for ${source} → ${destination}.`);
  }

  if ([...logModes.values()].includes('mysql')) {
    assert.equal(
      process.env.MCO2_RECOVERY_TEST_ISOLATED,
      '1',
      'Use a dedicated test cluster for MySQL-backed replay, then set MCO2_RECOVERY_TEST_ISOLATED=1.',
    );
  }
});

after(async () => {
  await closeAllPools();
});

test('Recovery writes are logged in MySQL', () => {
  const fallback = [...logModes].filter(([, mode]) => mode !== 'mysql').map(([node]) => node);
  assert.deepEqual(fallback, [], `Recovery log uses memory on ${fallback.join(', ')}.`);
});

async function seedTrip(fragment, fixture) {
  const tripId = generateExperimentTripId();
  const day = FRAGMENT_SAMPLE_DATES[fragment];
  await getNodePool(fragment).execute(
    `INSERT INTO taxi_trips (trip_id, tpep_pickup_datetime, tpep_dropoff_datetime,
      PULocationID, DOLocationID, trip_distance) VALUES (${ID_PARAM}, ?, ?, 1, 2, ?)`,
    [tripId, day + ' 10:00:00', day + ' 10:15:00', initialDistance],
  );
  fixture.tripId = tripId;
  await waitForReplica(getNodePool('node1'), tripId, initialDistance);
}

async function removeTrip(fragment, tripId) {
  await getNodePool(fragment).execute(`DELETE FROM taxi_trips WHERE trip_id = ${ID_PARAM}`, [tripId]);
  await waitForReplica(getNodePool('node1'), tripId, null);
}

async function readDistance(node, tripId) {
  const [rows] = await getNodePool(node).query({
    sql: `SELECT trip_distance FROM taxi_trips WHERE trip_id = ${ID_PARAM}`,
    values: [tripId],
    timeout: 5000,
  });
  return rows[0]?.trip_distance ?? null;
}

async function assertStillWaiting(destination, tripId) {
  const deadline = Date.now() + 1000;
  do {
    const observed = await readDistance(destination, tripId);
    assert.equal(observed, initialDistance,
      `${destination} had ${observed} mi before recovery. Expected ${initialDistance} mi until replay.`);
    await delay(100);
  } while (Date.now() < deadline);
}

function registerPair({ failureCase, runNumber, fragment, source, destination, logHosts }) {
  const fixture = {};

  test(`Recovery case ${failureCase}, run ${runNumber}, ${source} → ${destination}`, async (t) => {
    await seedTrip(fragment, fixture);
    const result = await runFailureRecoverySimulation({
      caseNumber: failureCase,
      targetFragment: fragment,
      writeOperation: 'UPDATE',
      tripId: fixture.tripId,
    });
    result.steps.forEach((step) => t.diagnostic(step));

    assert.equal(result.id, fixture.tripId);
    assert.equal(result.nodeOnlineAfter[destination], false);
    assert.equal(await readDistance(source, fixture.tripId), updatedDistance);
    const { entries, storageMode } = await getPendingReplicationLogs(source, destination);
    assert.ok(entries.some((entry) => String(entry.trip_id) === fixture.tripId &&
      entry.operation === 'UPDATE'), 'The source should record the missed UPDATE.');
    t.diagnostic(`The pending write is in ${storageMode}.`);
    await assertStillWaiting(destination, fixture.tripId);
    t.diagnostic(`${destination} stayed at ${initialDistance} mi throughout the pre-replay check.`);
  });

  test(`Recovery case ${failureCase + 1}, run ${runNumber}, ${destination} recovers`, async (t) => {
    const { tripId } = fixture;
    assert.ok(tripId, 'The preceding failure case must create a disposable trip.');
    try {
      const pending = await Promise.all(logHosts.map(async (host) =>
        (await getPendingReplicationLogs(host, destination)).entries));
      assert.deepEqual(pending.flat().map((entry) => String(entry.trip_id)), [tripId],
        'This run must own the only pending write in the destination queue.');

      const beforeReplay = await readDistance(destination, tripId);
      const result = await runFailureRecoverySimulation({
        caseNumber: failureCase + 1,
        targetFragment: fragment,
        tripId,
      });
      result.steps.forEach((step) => t.diagnostic(step));

      assert.equal(result.id, tripId);
      assert.equal(result.replayedCount, 1);
      assert.equal(result.nodeOnlineAfter[destination], true);
      assert.equal(await readDistance(source, tripId), updatedDistance);
      assert.equal(await readDistance(destination, tripId), updatedDistance);
      const remaining = await getPendingReplicationLogs(source, destination);
      assert.ok(remaining.entries.every((entry) => String(entry.trip_id) !== tripId),
        'The recovered trip must be cleared from the pending queue.');
      assert.equal(beforeReplay, initialDistance,
        `${destination} already had ${beforeReplay} mi before recovery. Replay did not deliver a missed change.`);
    } finally {
      await removeTrip(fragment, tripId);
      t.diagnostic('Removed the test trip from the fragment and Node 1.');
    }
  });
}

for (const [index, fragment] of fragments.entries()) {
  const runNumber = index + 1;
  registerPair({ failureCase: 1, runNumber, fragment, source: fragment, destination: 'node1', logHosts: ['node2', 'node3'] });
  registerPair({ failureCase: 3, runNumber, fragment, source: 'node1', destination: fragment, logHosts: ['node1'] });
}