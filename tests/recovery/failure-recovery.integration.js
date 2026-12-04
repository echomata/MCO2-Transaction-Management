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

async function assertStillWaiting(destination, tripId, expected) {
  const deadline = Date.now() + 1000;
  do {
    const observed = await readDistance(destination, tripId);
    assert.equal(observed, expected,
      `${destination} had ${observed} before recovery. Expected ${expected} until replay.`);
    await delay(100);
  } while (Date.now() < deadline);
}

function registerPair({
  failureCase, runNumber, fragment, source, destination, logHosts,
  writeOperation = 'UPDATE', browserFixture = false,
}) {
  const fixture = {};
  const expectedBefore = writeOperation === 'INSERT' ? null : initialDistance;
  const expectedAfter = writeOperation === 'INSERT' ? '4.25' : updatedDistance;
  const label = browserFixture ? `browser ${writeOperation}, ${fragment}` : `run ${runNumber}`;

  test(`Recovery case ${failureCase}, ${label}, ${source} → ${destination}`, async (t) => {
    if (!browserFixture) await seedTrip(fragment, fixture);
    const result = await runFailureRecoverySimulation({
      caseNumber: failureCase,
      targetFragment: fragment,
      writeOperation,
      tripId: fixture.tripId,
    });
    result.steps.forEach((step) => t.diagnostic(step));

    if (browserFixture) fixture.tripId = result.id;
    assert.ok(fixture.tripId);
    assert.equal(result.id, fixture.tripId);
    assert.equal(result.nodeOnlineAfter[destination], false);
    assert.equal(await readDistance(source, fixture.tripId), expectedAfter);
    const { entries, storageMode } = await getPendingReplicationLogs(source, destination);
    assert.ok(entries.some((entry) => String(entry.trip_id) === fixture.tripId &&
      entry.operation === writeOperation), 'The source should record the missed write.');
    t.diagnostic(`The pending write is in ${storageMode}.`);
    await assertStillWaiting(destination, fixture.tripId, expectedBefore);
    t.diagnostic(`${destination} stayed at ${expectedBefore ?? 'no row'} throughout the pre-replay check.`);

    if (failureCase === 1 && runNumber === 1) {
      await assert.rejects(runFailureRecoverySimulation({
        caseNumber: 1,
        targetFragment: fragment,
        writeOperation,
        tripId: fixture.tripId,
      }), { code: 'ER_DUP_ENTRY' });
      assert.equal(await readDistance(source, fixture.tripId), expectedAfter);
      t.diagnostic('A duplicate queue entry rolled back the second source update.');
    }
  });

  test(`Recovery case ${failureCase + 1}, ${label}, ${destination} recovers`, async (t) => {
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
      assert.equal(await readDistance(source, tripId), expectedAfter);
      assert.equal(await readDistance(destination, tripId), expectedAfter);
      const remaining = await getPendingReplicationLogs(source, destination);
      assert.ok(remaining.entries.every((entry) => String(entry.trip_id) !== tripId),
        'The recovered trip must be cleared from the pending queue.');
      assert.equal(beforeReplay, expectedBefore,
        `${destination} had ${beforeReplay} before recovery. Replay did not deliver the expected missed change.`);
      t.diagnostic(`${destination} changed from ${beforeReplay ?? 'no row'} to ${expectedAfter} mi after replay; the entry is no longer pending.`);

      if (failureCase === 3 && writeOperation === 'INSERT') {
        const followUp = {};
        try {
          await seedTrip(fragment, followUp);
          t.diagnostic(`A new write on ${fragment} still reached Node 1 after the replay.`);
        } finally {
          if (followUp.tripId) await removeTrip(fragment, followUp.tripId);
        }
      }
    } finally {
      await removeTrip(fragment, tripId);
      t.diagnostic('Removed the test trip from the fragment and Node 1.');
    }
  });
}

for (const writeOperation of ['INSERT', 'UPDATE']) {
  registerPair({ failureCase: 1, fragment: 'node3', source: 'node3', destination: 'node1',
    logHosts: ['node2', 'node3'], writeOperation, browserFixture: true });
}

for (const fragment of ['node2', 'node3']) {
  registerPair({ failureCase: 3, fragment, source: 'node1', destination: fragment,
    logHosts: ['node1'], writeOperation: 'INSERT', browserFixture: true });
}

for (const [index, fragment] of fragments.entries()) {
  const runNumber = index + 1;
  registerPair({ failureCase: 1, runNumber, fragment, source: fragment, destination: 'node1', logHosts: ['node2', 'node3'] });
  registerPair({ failureCase: 3, runNumber, fragment, source: 'node1', destination: fragment, logHosts: ['node1'] });
}
