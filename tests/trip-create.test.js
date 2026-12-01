import assert from 'node:assert/strict';
import { after, test } from 'node:test';
import { getNodePool } from '../src/lib/server/database/node.js';
import { createTrip } from '../src/lib/server/database/trips.js';

// The test replaces execute before issuing a query, so it needs no database connection.
process.env.MYSQL_NODE3_HOST ||= '127.0.0.1';
process.env.MYSQL_NODE3_PASSWORD ||= 'unused';
const pool = getNodePool('node3');
after(() => pool.end());

const trip = {
  pickupAt: '2030-06-01 10:00:00',
  dropoffAt: '2030-06-01 10:15:00',
  pickupLocation: 246,
  dropoffLocation: 48,
  distance: '4.50'
};
const tripId = '15629382687806853247';
const mysqlError = (code) => Object.assign(new Error(code), { code });

test('retries a timed-out insert with the same trip ID and recognizes an already saved trip', async (t) => {
  let call = 0;
  const execute = t.mock.method(pool, 'execute', async () => {
    call += 1;
    if (call === 1) throw mysqlError('ETIMEDOUT');
    if (call === 2) throw mysqlError('ER_DUP_ENTRY');
    return [[{ 1: 1 }]];
  });

  assert.equal(await createTrip('node3', tripId, trip), true);
  assert.equal(execute.mock.callCount(), 3);
  const [insert, retry, select] = execute.mock.calls.map((entry) => entry.arguments);
  assert.deepEqual(retry, insert);
  assert.equal(insert[1][0], tripId);
  assert.match(select[0], /^SELECT /);
  assert.deepEqual(select[1], insert[1]);
});

test('surfaces a database error without retrying when it is permanent', async (t) => {
  const execute = t.mock.method(pool, 'execute', async () => {
    throw mysqlError('ER_TABLEACCESS_DENIED_ERROR');
  });
  await assert.rejects(createTrip('node3', tripId, trip), { code: 'ER_TABLEACCESS_DENIED_ERROR' });
  assert.equal(execute.mock.callCount(), 1);
});
