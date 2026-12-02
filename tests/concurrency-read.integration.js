import assert from 'node:assert/strict';
import test from 'node:test';
import { runReadCase } from '../src/lib/server/concurrency/read-cases.js';

for (const caseNumber of [1, 2]) {
  for (const [index, fragment] of ['node2', 'node3', 'node2'].entries()) {
    test(`Case ${caseNumber}, run ${index + 1}, ${fragment}`, async (t) => {
      const result = await runReadCase(caseNumber, fragment);
      result.steps.forEach((step) => t.diagnostic(step));
      if (caseNumber === 1) {
        assert.ok(result.centralRead !== null);
        assert.equal(result.centralRead, result.fragmentRead);
      } else {
        assert.equal(result.writerRead, '5.50');
        assert.equal(result.centralRead, '4.50');
        assert.equal(result.routedRead, '4.50');
        assert.equal(result.finalFragment, '5.50');
        assert.equal(result.finalCentral, '5.50');
      }
    });
  }
}