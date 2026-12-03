import { fail } from '@sveltejs/kit';
import { ExperimentError, runReadCase } from '#lib/server/concurrency/read-cases.js';
import { runCase3ConcurrentWrites } from '#lib/server/concurrency/simulator.js';

export const actions = {
  default: async ({ request }) => {
    const fields = await request.formData();
    const caseNumber = Number(fields.get('case'));
    const fragment = fields.get('fragment');
    if (![1, 2, 3].includes(caseNumber) || !['node2', 'node3'].includes(fragment)) {
      return fail(400, { error: 'Choose a valid case and fragment.' });
    }
    try {
      const result = caseNumber === 3
        ? await runCase3ConcurrentWrites({ fragment })
        : await runReadCase(caseNumber, fragment);
      return { caseNumber, fragment, result };
    } catch (error) {
      console.error('[concurrency]', caseNumber, fragment, error.code ?? error.name);
      return fail(503, { caseNumber, fragment, error: error instanceof ExperimentError
        ? error.message : 'Could not finish the run. Check the database connections and try again.' });
    }
  }
};