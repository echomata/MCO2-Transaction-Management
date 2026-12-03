import assert from 'node:assert/strict';
import { after, test } from 'node:test';
import { runCase3ConcurrentWrites, verifyTripConsistency } from '../src/lib/server/concurrency/simulator.js';
import { getNodePool } from '../src/lib/server/database/node.js';

after(async () => {
  await Promise.all(['node1', 'node2', 'node3'].map((node) => getNodePool(node).end()));
});

for (const [index, fragment] of ['node2', 'node3', 'node2'].entries()) {
  test(`Case 3, run ${index + 1}, ${fragment}`, async (t) => {
    const result = await runCase3ConcurrentWrites({ fragment });
    result.steps.forEach((step) => t.diagnostic(step));

    const [central, owner] = result.transactions;
    assert.deepEqual(
      result.transactions.map(({ status, waited, beforeDistance }) => [status, waited, beforeDistance]),
      [['COMMITTED', false, '4.50'], ['COMMITTED', true, '5.50']],
    );
    assert.equal(central.updatedTrip.trip_distance, '5.50');
    assert.equal(owner.updatedTrip.trip_distance, '7.50');
    assert.equal(result.consistency.isConsistent, true);
    assert.equal(result.consistency.centralRow.trip_distance, '7.50');
    assert.equal(result.consistency.fragmentRow.trip_distance, '7.50');

    const afterCleanup = await verifyTripConsistency(result.id, fragment);
    assert.equal(afterCleanup.isConsistent, true);
    assert.equal(afterCleanup.centralRow, null);
    assert.equal(afterCleanup.fragmentRow, null);
  });
}