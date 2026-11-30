import assert from 'node:assert/strict';
import test from 'node:test';
import {
  buildTripQuery,
  TripFilterError,
  PAGE_SIZE
} from '../src/lib/server/database/trip-query.js';

// These tests do not connect to or modify the cloud databases.
test('unfiltered browsing fetches a bounded page and one lookahead row', () => {
  const query = buildTripQuery(new URLSearchParams());
  assert.deepEqual(query.values, [PAGE_SIZE + 1, 0]);
  assert.equal(query.page, 1);
  assert.ok(!query.sql.includes('WHERE'));
});

test('date and location filters use SQL parameters and an inclusive end day', () => {
  const query = buildTripQuery(
    new URLSearchParams('from=2025-01-01&to=2025-01-17&pickup=229&dropoff=237&page=2')
  );
  assert.ok(query.sql.includes('tpep_pickup_datetime < DATE_ADD(?, INTERVAL 1 DAY)'));
  assert.ok(!query.sql.includes('229'));
  assert.deepEqual(query.values, [
    '2025-01-01 00:00:00',
    '2025-01-17 00:00:00',
    229,
    237,
    PAGE_SIZE + 1,
    PAGE_SIZE
  ]);
});

test('invalid dates and reversed ranges are rejected before querying', () => {
  for (const input of [
    'from=2025-02-30',
    'from=not-a-date',
    'to=9999-12-31',
    'from=2025-01-20&to=2025-01-01'
  ]) {
    assert.throws(() => buildTripQuery(new URLSearchParams(input)), TripFilterError);
  }
});

test('invalid and injected location values cannot enter the query', () => {
  for (const value of ['-1', '0', '1.5', '2147483648', '229 OR 1=1']) {
    assert.throws(() => buildTripQuery(new URLSearchParams({ pickup: value })), TripFilterError);
    assert.throws(() => buildTripQuery(new URLSearchParams({ dropoff: value })), TripFilterError);
  }
});

test('page values cannot create negative, unlimited, or fractional offsets', () => {
  for (const value of ['0', '-1', '501', '1.5', 'Infinity']) {
    assert.throws(() => buildTripQuery(new URLSearchParams({ page: value })), TripFilterError);
  }
});