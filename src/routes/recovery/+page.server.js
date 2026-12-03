import { fail } from '@sveltejs/kit';
import { getNodeStatuses } from '#lib/server/database/node.js';
import { runFailureRecoverySimulation } from '#lib/server/recovery/recoveryManager.js';

export function load() {
  return { nodeOnline: getNodeStatuses() };
}

export const actions = {
  default: async ({ request }) => {
    const fields = await request.formData();
    const caseNumber = Number(fields.get('case'));
    const targetFragment = fields.get('fragment');
    const writeOperation = fields.get('writeOperation') === 'INSERT' ? 'INSERT' : 'UPDATE';

    if (![1, 2, 3, 4].includes(caseNumber) || !['node2', 'node3'].includes(targetFragment)) {
      return fail(400, { error: 'Choose a valid recovery case (1–4) and fragment.' });
    }

    try {
      const result = await runFailureRecoverySimulation({
        caseNumber,
        targetFragment,
        writeOperation,
      });
      return { caseNumber, targetFragment, writeOperation, result };
    } catch (error) {
      console.error('[recovery]', caseNumber, targetFragment, error.code ?? error.name);
      return fail(503, {
        caseNumber,
        targetFragment,
        error:
          error instanceof Error
            ? error.message
            : 'Could not finish the recovery run. Check the database connections and try again.',
      });
    }
  },
};
