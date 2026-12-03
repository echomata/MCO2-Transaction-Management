import mysql from 'mysql2/promise';

const pools = new Map();
const nodeOnline = {
  node1: true,
  node2: true,
  node3: true,
};

export function buildNodeConfig(nodeNum) {
  const prefix = `MYSQL_NODE${nodeNum}_`;
  const host = process.env[`${prefix}HOST`]?.trim();
  const password = process.env[`${prefix}PASSWORD`];
  const port = Number(process.env[`${prefix}PORT`] || 3306);

  if (!host) throw new Error(`Missing ${prefix}HOST in environment.`);
  if (!password) throw new Error(`Missing ${prefix}PASSWORD in environment.`);
  if (!Number.isInteger(port) || port < 1 || port > 65535) {
    throw new Error(`Invalid ${prefix}PORT in environment.`);
  }

  // Keep decimal columns as strings so read-cases.js strict checks ('4.50', '5.50') stay intact.
  return {
    host,
    port,
    password,
    user: process.env.MYSQL_USER || 'mco2_app',
    database: process.env.MYSQL_DATABASE || 'mco2_distributed',
    dateStrings: true,
    connectTimeout: 3000,
  };
}

export function getNodePool(nodeId) {
  if (!pools.has(nodeId)) {
    const nodeNum = nodeId === 'node1' ? 1 : nodeId === 'node2' ? 2 : 3;
    pools.set(
      nodeId,
      mysql.createPool({
        ...buildNodeConfig(nodeNum),
        connectionLimit: 5,
        waitForConnections: true,
        queueLimit: 10,
      }),
    );
  }
  return pools.get(nodeId);
}

export function isNodeOnline(nodeId) {
  return Boolean(nodeOnline[nodeId]);
}

export function setNodeOnline(nodeId, online) {
  nodeOnline[nodeId] = Boolean(online);
}

export function getNodeStatuses() {
  return { ...nodeOnline };
}

export async function closeAllPools() {
  await Promise.all([...pools.values()].map((pool) => pool.end()));
  pools.clear();
}
