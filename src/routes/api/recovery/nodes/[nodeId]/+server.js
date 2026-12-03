import { json } from '@sveltejs/kit';
import { getNodeStatuses, setNodeOnline } from '#lib/server/database/node.js';

const VALID_NODES = new Set(['node1', 'node2', 'node3']);

export async function POST({ params, request }) {
  const { nodeId } = params;
  if (!VALID_NODES.has(nodeId)) {
    return json({ error: 'Invalid nodeId. Must be node1, node2, or node3.' }, { status: 400 });
  }

  const body = await request.json().catch(() => null);
  if (!body || typeof body.online !== 'boolean') {
    return json({ error: 'online must be a boolean.' }, { status: 400 });
  }

  setNodeOnline(nodeId, body.online);
  return json({ nodeId, online: body.online, nodeOnline: getNodeStatuses() });
}
