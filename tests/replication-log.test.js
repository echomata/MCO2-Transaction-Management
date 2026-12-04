import assert from 'node:assert/strict';
import { after, test } from 'node:test';
import { closeAllPools, getNodePool } from '../src/lib/server/database/node.js';
import {
  appendReplicationLog,
  getPendingReplicationLogs,
  markReplicationLogApplied,
} from '../src/lib/server/replication/replicator.js';

process.env.MYSQL_NODE1_HOST ||= '127.0.0.1';
process.env.MYSQL_NODE1_PASSWORD ||= 'unused';
const pool = getNodePool('node1');
after(closeAllPools);

test('marks a pending entry applied using both parts of the key', async (t) => {
  const execute = t.mock.method(pool, 'execute', async () => [{ affectedRows: 1 }]);

  await markReplicationLogApplied('node1', { lsn: 1, source_node: 'node2' });

  const [sql, params] = execute.mock.calls[0].arguments;
  assert.match(sql, /WHERE lsn = \? AND source_node = \? AND status = 'PENDING'/);
  assert.deepEqual(params, [1, 'node2']);
});

test('reads only pending entries originating on the queue host', async (t) => {
  const execute = t.mock.method(pool, 'execute', async () => [[]]);

  await getPendingReplicationLogs('node1', 'node2');

  const [sql, params] = execute.mock.calls[0].arguments;
  assert.match(sql, /WHERE source_node = \? AND target_node = \? AND status = 'PENDING'/);
  assert.deepEqual(params, ['node1', 'node2']);
});

test('an incorrect source cannot mark an in-memory entry applied', async (t) => {
  t.mock.method(pool, 'execute', async () => {
    throw Object.assign(new Error('Missing replication log'), { code: 'ER_NO_SUCH_TABLE' });
  });
  const lsn = await appendReplicationLog({
    logHostNode: 'node1',
    sourceNode: 'node1',
    targetNode: 'node2',
    txId: 'test',
    operation: 'UPDATE',
    trip: { trip_id: '123' },
    status: 'PENDING',
  });

  await markReplicationLogApplied('node1', { lsn, source_node: 'node3' });
  const { entries: pending } = await getPendingReplicationLogs('node1', 'node2');
  assert.deepEqual(pending.map((entry) => entry.lsn), [lsn]);

  await markReplicationLogApplied('node1', pending[0]);
  const { entries: remaining } = await getPendingReplicationLogs('node1', 'node2');
  assert.deepEqual(remaining, []);
});
