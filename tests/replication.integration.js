import assert from 'node:assert/strict';
import test from 'node:test';
import mysql from 'mysql2/promise';

const cutoff = '2025-01-17 00:00:00';
const signatureQuery = `
  SELECT /*+ MAX_EXECUTION_TIME(60000) */ fragment,
    CAST(COUNT(*) AS CHAR) AS rowCount,
    CAST(SUM(CAST(CONV(SUBSTRING(rowHash, 1, 16), 16, 10) AS UNSIGNED)) AS CHAR) AS checksum1,
    CAST(SUM(CAST(CONV(SUBSTRING(rowHash, 17, 16), 16, 10) AS UNSIGNED)) AS CHAR) AS checksum2
  FROM (
    SELECT CASE WHEN tpep_pickup_datetime < ? THEN 2 ELSE 3 END AS fragment,
      SHA2(CONCAT_WS('|',
        DATE_FORMAT(tpep_pickup_datetime, '%Y-%m-%d %H:%i:%s.%f'),
        DATE_FORMAT(tpep_dropoff_datetime, '%Y-%m-%d %H:%i:%s.%f'),
        PULocationID, DOLocationID, trip_distance
      ), 256) AS rowHash
    FROM taxi_trips
  ) AS trips
  GROUP BY fragment`;

async function readSignatures(node) {
  const prefix = `MYSQL_NODE${node}_`;
  const host = process.env[prefix + 'HOST']?.trim();
  const password = process.env[prefix + 'PASSWORD'];
  const port = Number(process.env[prefix + 'PORT'] || 3306);

  assert.ok(host, `Set ${prefix}HOST in .env or the environment.`);
  assert.ok(password, `Set ${prefix}PASSWORD in .env or the environment.`);
  assert.ok(Number.isInteger(port) && port > 0 && port <= 65535,
    `Set ${prefix}PORT to a port between 1 and 65535.`);

  let connection;
  try {
    connection = await mysql.createConnection({
      host,
      port,
      password,
      user: process.env.MYSQL_USER || 'mco2_app',
      database: process.env.MYSQL_DATABASE || 'mco2_distributed',
      connectTimeout: 3000
    });
    const [rows] = await connection.query({ sql: signatureQuery, values: [cutoff], timeout: 65000 });
    await connection.end();
    return rows;
  } catch (error) {
    connection?.destroy();
    assert.fail(`Node ${node} could not read taxi_trips (${error.code ?? 'unknown error'}).`);
  }
}

test('taxi_trips fragments match Node 1', async (t) => {
  const results = await Promise.allSettled([1, 2, 3].map(readSignatures));
  const failures = results.filter((result) => result.status === 'rejected');
  assert.equal(failures.length, 0, failures.map((result) => result.reason.message).join('\n'));

  const [central, ...fragments] = results.map((result) => result.value);
  for (const [index, actual] of fragments.entries()) {
    const node = index + 2;
    await t.test(`Node ${node} matches its pickup-date fragment`, (t) => {
      const expected = central.find((row) => row.fragment === node);
      assert.ok(expected, `Node 1 has no rows for fragment ${node}.`);
      const misplaced = actual.find((row) => row.fragment !== node);
      assert.equal(
        misplaced,
        undefined,
        `Node ${node} has ${misplaced?.rowCount} rows outside its pickup-date fragment.`
      );
      // Summing row hashes preserves duplicate counts and ignores storage order.
      assert.deepEqual(actual, [expected], `Node ${node} differs from its fragment on Node 1.`);
      t.diagnostic(`${expected.rowCount} rows matched Node 1 by count and checksum.`);
    });
  }
});
