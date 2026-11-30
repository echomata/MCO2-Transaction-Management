import mysql from 'mysql2/promise';

const pools = new Map();

function buildNodeConfig(nodeNum) {
  const prefix = `MYSQL_NODE${nodeNum}_`;
  const host = process.env[`${prefix}HOST`]?.trim();
  const password = process.env[`${prefix}PASSWORD`];
  const port = Number(process.env[`${prefix}PORT`] || 3306);

  if (!host) throw new Error(`Missing ${prefix}HOST in environment.`);
  if (!password) throw new Error(`Missing ${prefix}PASSWORD in environment.`);

  // FIX from Commit 01: Preserve exact datetime(6) microsecond strings & numeric decimal(10,2)
  return {
    host,
    port,
    password,
    user: process.env.MYSQL_USER || 'mco2_app',
    database: process.env.MYSQL_DATABASE || 'mco2_distributed',
    dateStrings: true,
    decimalNumbers: true,
    waitForConnections: true,
    connectionLimit: 10,
    connectTimeout: 5000,
  };
}

export function getNodePool(nodeId) {
  if (!pools.has(nodeId)) {
    const nodeNum = nodeId === 'node1' ? 1 : nodeId === 'node2' ? 2 : 3;
    pools.set(nodeId, mysql.createPool(buildNodeConfig(nodeNum)));
  }
  return pools.get(nodeId);
}
