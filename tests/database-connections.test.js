import assert from 'node:assert/strict';
import test from 'node:test';
import mysql from 'mysql2/promise';

for (const node of [1, 2, 3]) {
  test(`Node ${node} accepts a MySQL connection`, async () => {
    const prefix = `MYSQL_NODE${node}_`;
    const host = process.env[prefix + 'HOST']?.trim();
    const password = process.env[prefix + 'PASSWORD'];
    const port = Number(process.env[prefix + 'PORT'] || 3306);

    assert.ok(host, `Set ${prefix}HOST in .env or the environment.`);
    assert.ok(password, `Set ${prefix}PASSWORD in .env or the environment.`);
    assert.ok(Number.isInteger(port) && port > 0 && port <= 65535,
      `Set ${prefix}PORT to a port between 1 and 65535.`);

    let connection;
    let rows;
    try {
      connection = await mysql.createConnection({
        host,
        port,
        password,
        user: process.env.MYSQL_USER || 'mco2_app',
        database: process.env.MYSQL_DATABASE || 'mco2_distributed',
        connectTimeout: 3000
      });
      [rows] = await connection.query({ sql: 'SELECT 1 AS connected', timeout: 5000 });
      await connection.end();
    } catch (error) {
      connection?.destroy();
      assert.fail(`MySQL connection check failed (${error.code ?? 'unknown error'}).`);
    }

    assert.equal(rows[0]?.connected, 1);
  });
}
