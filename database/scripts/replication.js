import { randomInt } from 'node:crypto';
import { setTimeout as delay } from 'node:timers/promises';
import mysql from 'mysql2/promise';

const nodes = [1, 2, 3];
const sources = [2, 3];
const privateHosts = { 1: '10.20.200.58', 2: '10.20.200.59', 3: '10.20.200.60' };
const channel = (node) => `node${node}`;
const replicationUser = 'replicator';

function required(name) {
  const value = process.env[name];
  if (!value) throw new Error(`Set ${name} in .env or the environment.`);
  return value;
}

function integer(name, value, min, max) {
  const number = Number(value);
  if (!/^\d+$/.test(value) || !Number.isSafeInteger(number) || number < min || number > max) {
    throw new Error(`${name} must be an integer from ${min} to ${max}.`);
  }
  return number;
}

function connectionOptions(node, requireAdmin) {
  const prefix = `MYSQL_NODE${node}_`;
  const admin = process.env.MYSQL_REPLICATION_ADMIN_USER;
  return {
    host: required(`${prefix}HOST`),
    port: integer(`${prefix}PORT`, process.env[`${prefix}PORT`] || '3306', 1, 65535),
    user: requireAdmin ? required('MYSQL_REPLICATION_ADMIN_USER') : admin || process.env.MYSQL_USER || 'mco2_app',
    password: required(`${prefix}${requireAdmin || admin ? 'ADMIN_PASSWORD' : 'PASSWORD'}`),
    database: process.env.MYSQL_DATABASE || 'mco2_distributed',
    connectTimeout: 5000,
    supportBigNumbers: true,
    bigNumberStrings: true
  };
}

async function onNode(node, operation, action) {
  try {
    return await action();
  } catch (error) {
    // Driver errors can contain the full SQL, including credentials.
    throw new Error(`Node ${node} ${operation} failed (${error.code || 'unknown MySQL error'}).`);
  }
}

async function withNodes(selected, requireAdmin, action) {
  const options = selected.map((node) => [node, connectionOptions(node, requireAdmin)]);
  const connections = new Map();
  try {
    for (const [node, config] of options) {
      connections.set(node, await onNode(node, 'connection', () => mysql.createConnection(config)));
    }
    await action(async (node, operation, sql, values = [], timeout = 10000) => {
      const connection = connections.get(node);
      const [rows] = await onNode(node, operation, async () => {
        try {
          return await connection.query({ sql, values, timeout });
        } catch (error) {
          if (error.code === 'PROTOCOL_SEQUENCE_TIMEOUT') {
            connection.destroy();
            connections.delete(node);
          }
          throw error;
        }
      });
      return rows;
    });
  } finally {
    await Promise.all([...connections.values()].map(async (connection) => {
      try {
        await connection.end();
      } catch {
        connection.destroy();
      }
    }));
  }
}

async function inspectNodes(query, selected) {
  const identities = [];
  for (const node of selected) {
    const [identity] = await query(node, 'server inspection', `
      SELECT @@hostname AS hostname, @@server_id AS serverId, @@log_bin AS logBin,
        @@binlog_format AS binlogFormat, @@session.sql_mode AS sqlMode`);
    identities.push({ node, ...identity });
  }
  if (new Set(identities.map(({ serverId }) => serverId)).size !== selected.length ||
      identities.some(({ serverId }) => Number(serverId) === 0)) {
    throw new Error('Each node must have a distinct, nonzero MySQL server ID.');
  }
  return identities;
}

async function readChannels(query) {
  const rows = await query(1, 'replica status', 'SHOW REPLICA STATUS');
  return new Map(rows.map((row) => [row.Channel_Name, row]));
}

function healthy(row) {
  return row?.Replica_IO_Running === 'Yes' && row.Replica_SQL_Running === 'Yes' &&
    Number(row.Last_Errno) === 0 && Number(row.Last_IO_Errno) === 0 &&
    Number(row.Last_SQL_Errno) === 0 && row.Last_IO_Error === '' && row.Last_SQL_Error === '';
}

function reportChannels(channels) {
  console.table(sources.map((node) => {
    const row = channels.get(channel(node));
    return {
      channel: channel(node),
      source: row ? `${row.Source_Host}:${row.Source_Port}` : 'missing',
      receiver: row?.Replica_IO_Running,
      applier: row?.Replica_SQL_Running,
      lastErrno: row?.Last_Errno,
      ioErrno: row?.Last_IO_Errno,
      sqlErrno: row?.Last_SQL_Errno,
      healthy: healthy(row)
    };
  }));
}

async function checkStatus(query, { wait = false } = {}) {
  const deadline = Date.now() + (wait ? 15000 : 0);
  let channels;
  do {
    channels = await readChannels(query);
    if (sources.every((node) => healthy(channels.get(channel(node)))) || Date.now() >= deadline) break;
    await delay(500);
  } while (true);
  reportChannels(channels);
  if (sources.some((node) => !healthy(channels.get(channel(node))))) {
    throw new Error('Both Node 1 replication channels must be running without errors.');
  }
}

async function inspect(query) {
  const rows = [];
  for (const { node, hostname, serverId, logBin, binlogFormat } of await inspectNodes(query, nodes)) {
    const [{ tripRows }] = await query(node, 'taxi trip count',
      'SELECT COUNT(*) AS tripRows FROM taxi_trips', [], 30000);
    rows.push({ node, hostname, serverId, logBin, binlogFormat, tripRows });
  }
  console.table(rows);
}

async function preflightSetup(query) {
  const [{ acquired }] = await query(1, 'setup lock', "SELECT GET_LOCK('mco2.replication.setup', 0) AS acquired");
  if (Number(acquired) !== 1) throw new Error('Another replication setup command is running.');

  const existing = await readChannels(query);
  if (sources.some((node) => existing.has(channel(node)))) {
    throw new Error('Setup requires fresh node2 and node3 channels. Run status to inspect existing channels.');
  }
  for (const { node, logBin, sqlMode } of await inspectNodes(query, nodes)) {
    if (sources.includes(node) && !Number(logBin)) throw new Error(`Enable binary logging on Node ${node}.`);
    if (sqlMode.split(',').includes('NO_BACKSLASH_ESCAPES')) {
      throw new Error(`Node ${node} setup requires a session SQL mode without NO_BACKSLASH_ESCAPES.`);
    }
  }
}

function replicaPassword() {
  const value = required('MYSQL_REPLICATION_PASSWORD');
  if ([...value].length > 32) throw new Error('MYSQL_REPLICATION_PASSWORD can contain at most 32 characters.');
  return value;
}

async function prepare(query) {
  const password = replicaPassword();
  const replicaHost = process.env.MYSQL_NODE1_REPLICATION_HOST || privateHosts[1];
  await preflightSetup(query);
  for (const node of nodes) {
    await query(node, 'probe table creation', `CREATE TABLE IF NOT EXISTS replication_test (
      id INT PRIMARY KEY,
      source_node VARCHAR(20)
    )`);
  }
  for (const node of sources) {
    await query(node, 'replication user creation', 'CREATE USER IF NOT EXISTS ?@? IDENTIFIED BY ?',
      [replicationUser, replicaHost, password]);
    await query(node, 'replication grant', 'GRANT REPLICATION SLAVE, REPLICATION CLIENT ON *.* TO ?@?',
      [replicationUser, replicaHost]);
  }
  console.log('Probe table and source replication accounts are ready. Run coordinates with the matching snapshot.');
}

async function coordinates(query) {
  for (const node of sources) {
    const [row] = await query(node, 'binary log coordinates', 'SHOW MASTER STATUS');
    if (!row) throw new Error(`Node ${node} returned no binary log coordinates.`);
    console.log(`MYSQL_NODE${node}_SOURCE_LOG_FILE=${row.File}`);
    console.log(`MYSQL_NODE${node}_SOURCE_LOG_POS=${row.Position}`);
  }
}

async function configure(query) {
  const password = replicaPassword();
  const settings = sources.map((node) => {
    const prefix = `MYSQL_NODE${node}_`;
    return {
      node,
      host: process.env[`${prefix}REPLICATION_HOST`] || privateHosts[node],
      port: integer(`${prefix}REPLICATION_PORT`, process.env[`${prefix}REPLICATION_PORT`] || '3306', 1, 65535),
      file: required(`${prefix}SOURCE_LOG_FILE`),
      position: integer(`${prefix}SOURCE_LOG_POS`, required(`${prefix}SOURCE_LOG_POS`), 4, Number.MAX_SAFE_INTEGER)
    };
  });

  await preflightSetup(query);
  for (const { node, file, position } of settings) {
    const logs = await query(node, 'binary log listing', 'SHOW BINARY LOGS');
    const log = logs.find((entry) => entry.Log_name === file);
    if (!log || BigInt(log.File_size) < BigInt(position)) {
      throw new Error(`Node ${node} cannot supply the configured binary log file and position.`);
    }
  }
  for (const { node, host, port, file, position } of settings) {
    await query(1, `${channel(node)} configuration`, `CHANGE REPLICATION SOURCE TO
      SOURCE_HOST = ?, SOURCE_PORT = ?, SOURCE_USER = ?, SOURCE_PASSWORD = ?,
      SOURCE_LOG_FILE = ?, SOURCE_LOG_POS = ?, GET_SOURCE_PUBLIC_KEY = 1 FOR CHANNEL ?`,
    [host, port, replicationUser, password, file, position, channel(node)]);
    console.log(`Configured ${channel(node)} on Node 1.`);
  }
  for (const node of sources) {
    await query(1, `${channel(node)} start`, 'START REPLICA FOR CHANNEL ?', [channel(node)]);
  }
  await checkStatus(query, { wait: true });
}

async function probe(query) {
  await inspectNodes(query, nodes);
  const id = randomInt(1000, 1073741824);
  const ids = [id, id + 1073741824];
  const select = 'SELECT id, source_node FROM replication_test WHERE id IN (?, ?)';
  for (const node of nodes) {
    const rows = await query(node, 'probe table check', select, ids);
    if (rows.length) throw new Error(`Probe ID collision on Node ${node}. Rerun to generate new IDs.`);
  }
  console.log(`Probe IDs: Node 2 = ${ids[0]}, Node 3 = ${ids[1]}`);
  for (const [index, node] of sources.entries()) {
    await query(node, 'probe insert', 'INSERT INTO replication_test (id, source_node) VALUES (?, ?)',
      [ids[index], `Node ${node}`]);
  }

  const deadline = Date.now() + 30000;
  let missing;
  do {
    const rows = await query(1, 'probe read', select, ids);
    missing = sources.filter((node, index) => !rows.some((row) =>
      Number(row.id) === ids[index] && row.source_node === `Node ${node}`));
    if (!missing.length) {
      console.table(rows);
      console.log('Node 1 received both probe rows.');
      return;
    }
    if (Date.now() >= deadline) break;
    await delay(500);
  } while (true);
  throw new Error(`Node 1 did not receive the expected probe row from ${missing.map((node) => `Node ${node}`).join(' and ')}.`);
}

const commands = new Map([
  ['inspect', { selected: nodes, run: inspect }],
  ['prepare', { selected: nodes, admin: true, run: prepare }],
  ['coordinates', { selected: sources, run: coordinates }],
  ['configure', { selected: nodes, admin: true, run: configure }],
  ['status', { selected: [1], run: checkStatus }],
  ['probe', { selected: nodes, run: probe }]
]);

try {
  const command = commands.get(process.argv[2]);
  if (!command || process.argv.length !== 3) {
    throw new Error(`Usage: npm run replication -- <${[...commands.keys()].join('|')}>`);
  }
  await withNodes(command.selected, command.admin, command.run);
} catch (error) {
  console.error(error.message);
  process.exitCode = 1;
}
