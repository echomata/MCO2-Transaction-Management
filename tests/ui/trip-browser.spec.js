import { expect, test } from '@playwright/test';

test.beforeEach(async ({ page }) => {
  await page.goto('/');
});

test('searches trips and keeps the filter on the next page', async ({ page }) => {
  await page.getByRole('spinbutton', { name: 'Pickup location ID', exact: true }).fill('101');
  await page.getByRole('button', { name: 'Search' }).click();
  await expect(page.getByText('1 active filter')).toBeVisible();
  await expect(page.locator('tbody tr')).toHaveCount(20);
  await page.getByRole('link', { name: 'Next page' }).click();
  await expect(page.locator('tbody tr')).toHaveCount(1);
  await expect(
    page.getByRole('spinbutton', { name: 'Pickup location ID', exact: true })
  ).toHaveValue('101');
  await expect(page.getByRole('button', { name: 'Next page' })).toBeDisabled();
  await page.getByRole('link', { name: 'Clear filters' }).click();
  await expect(page.getByText('Page 1', { exact: true })).toBeVisible();
  await expect(
    page.getByRole('spinbutton', { name: 'Pickup location ID', exact: true })
  ).toHaveValue('');
});

test('distinguishes an empty search from an invalid page', async ({ page }) => {
  const startHydration = Promise.withResolvers();
  await page.route('**/@sveltejs/kit/src/runtime/client/entry.js', async (route) => {
    await startHydration.promise;
    await route.continue();
  });
  const dropoff = page.getByRole('spinbutton', { name: 'Drop-off location ID', exact: true });
  try {
    await page.reload({ waitUntil: 'domcontentloaded' });
    await dropoff.fill('999');
  } finally {
    startHydration.resolve();
  }
  await page.waitForLoadState('networkidle');
  await expect(dropoff).toHaveValue('999');
  await page.getByRole('button', { name: 'Search' }).click();
  await expect(page.getByRole('heading', { name: 'No trips found' })).toBeVisible();
  await page.goto('/?page=0');
  await expect(page.getByRole('alert')).toContainText('Page must be between');
  await page.getByRole('link', { name: 'Try again' }).click();
  await expect(page.locator('tbody tr')).toHaveCount(20);
});

test('shows the page summary and opens recovery directly on a narrow screen', async ({ page }) => {
  await page.setViewportSize({ width: 320, height: 844 });
  const summary = page.getByRole('region', { name: 'Trip Summary' });
  await expect(summary.getByText('Calculated from this page only')).toBeVisible();

  const nav = page.getByRole('navigation', { name: 'Main navigation' });
  await nav.getByRole('link', { name: 'Failure & Recovery' }).click();
  await expect(page.getByRole('heading', { name: 'Failure & Recovery cases' })).toBeVisible();
});

test('opens trip details on a narrow screen and starts the next draft with no locations', async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await page
    .getByRole('button', { name: /View trip from location/ })
    .first()
    .click();
  const details = page.getByRole('dialog', { name: 'Trip details' });
  await expect(details.getByLabel('Pickup location ID')).toHaveValue('101');
  await expect(details.getByLabel('Drop-off location ID')).toHaveValue('202');
  await expect(details.getByLabel('Trip distance')).toHaveValue('3.50');
  await details.getByRole('button', { name: 'Close', exact: true }).click();
  await page
    .getByRole('main')
    .getByRole('button', { name: /New trip/ })
    .click();
  const draft = page.getByRole('dialog', { name: 'New trip' });
  await expect(draft.getByLabel('Pickup location ID')).toBeEmpty();
  await expect(draft.getByRole('button', { name: 'Save trip' })).toBeEnabled();
});

test('validates a trip and clears feedback when the user corrects the fields', async ({ page }) => {
  await page
    .getByRole('main')
    .getByRole('button', { name: /New trip/ })
    .click();
  const dialog = page.getByRole('dialog');
  const validate = dialog.getByRole('button', { name: 'Validate trip' });
  const status = dialog.getByRole('status');
  await dialog.getByLabel('Pickup date & time').fill('');
  await validate.click();
  await expect(dialog.getByLabel('Pickup date & time')).toBeFocused();
  await expect(status).toContainText('Pickup date & time');
  await dialog.getByLabel('Pickup date & time').fill('2025-01-01T10:00');
  await dialog.getByLabel('Drop-off date & time').fill('2025-01-01T10:00');
  await dialog.getByLabel('Pickup location ID').fill('0');
  await dialog.getByLabel('Drop-off location ID').fill('202');
  await dialog.getByLabel('Trip distance').fill('-1');
  await validate.click();
  await expect(status).toContainText('Pickup location ID');
  await dialog.getByLabel('Pickup location ID').fill('101');
  await validate.click();
  await expect(status).toContainText('Trip distance');
  await dialog.getByLabel('Trip distance').fill('1.234');
  await validate.click();
  await expect(status).toContainText('Trip distance');
  await dialog.getByLabel('Trip distance').fill('0');
  await validate.click();
  await expect(status).toHaveText('Drop-off must be later than pickup.');
  await dialog.getByLabel('Drop-off date & time').fill('2025-01-01T10:01');
  await expect(status).toBeEmpty();
  await validate.click();
  await expect(status).toHaveText('Trip details are valid.');
  await expect(dialog.getByRole('button', { name: 'Save trip' })).toBeEnabled();
});

test('edits the selected trip and rejects a stale delete', async ({ page, context }) => {
  const otherPage = await context.newPage();
  await otherPage.goto('/');
  for (const tab of [page, otherPage]) {
    await tab
      .getByRole('button', { name: /View trip from location/ })
      .nth(1)
      .click();
  }
  const dialog = page.getByRole('dialog');
  await dialog.getByLabel('Trip distance').fill('7.25');
  await dialog.getByRole('button', { name: 'Save changes' }).click();
  await expect(page.getByRole('status')).toContainText('Trip saved.');
  await expect(page.locator('tbody tr').nth(1)).toContainText('7.25');
  await expect(page.locator('tbody tr').first()).toContainText('3.50');
  otherPage.once('dialog', (confirmation) => confirmation.accept());
  await otherPage.getByRole('button', { name: 'Delete trip' }).click();
  await expect(otherPage.getByRole('dialog').getByRole('status')).toContainText(
    'changed or was deleted'
  );
});

test('rejects a fragment move and deletes only after confirmation', async ({ page }) => {
  await page.goto('/?from=2025-01-17&to=2025-01-17');
  await page.getByRole('button', { name: /View trip from location/ }).click();
  const dialog = page.getByRole('dialog');
  await dialog.getByLabel('Pickup date & time').fill('2025-01-16T10:00');
  await dialog.getByRole('button', { name: 'Save changes' }).click();
  await expect(dialog.getByRole('status')).toContainText('another fragment');
  page.once('dialog', (confirmation) => confirmation.dismiss());
  await dialog.getByRole('button', { name: 'Delete trip' }).click();
  await expect(dialog).toBeVisible();
  page.once('dialog', (confirmation) => confirmation.accept());
  await dialog.getByRole('button', { name: 'Delete trip' }).click();
  await expect(page.getByRole('status')).toContainText('Trip deleted.');
  await expect(page.getByRole('heading', { name: 'No trips found' })).toBeVisible();
});
for (const [day, node] of [
  ['2025-01-16', 2],
  ['2025-01-17', 3]
]) {
  test('creates a trip on Node ' + node + ' and recognizes a retry', async ({ page }) => {
    await page.clock.setFixedTime(new Date('2025-03-10T10:15:48Z'));
    await page.goto('/?pickup=777&from=' + day + '&to=' + day);
    await page.getByRole('main').getByRole('button', { name: 'New trip' }).click();
    const dialog = page.getByRole('dialog');
    const pickupTime = dialog.getByLabel('Pickup date & time');
    const dropoffTime = dialog.getByLabel('Drop-off date & time');
    for (const input of [pickupTime, dropoffTime]) {
      await expect(input).toHaveAttribute('step', '1');
      expect(
        await input.evaluate((element) => new Date(element.value + 'Z').getUTCSeconds())
      ).toBe(0);
    }
    await pickupTime.fill(day + (node === 2 ? 'T00:00' : 'T00:00:12'));
    await dropoffTime.fill(day + (node === 2 ? 'T00:15' : 'T00:00:49'));
    await dialog.getByLabel('Pickup location ID').fill('777');
    await dialog.getByLabel('Drop-off location ID').fill('202');
    await dialog.getByLabel('Trip distance').fill('2.50');
    const submitted = page.waitForResponse((response) => response.url().endsWith('/trips'));
    await dialog.getByRole('button', { name: 'Save trip' }).click();
    const response = await submitted;
    expect(response.status()).toBe(201);
    const { tripId } = await response.json();
    expect(BigInt(tripId) >> 62n).toBe(BigInt(node));
    await expect(page.getByRole('status')).toContainText(
      'Trip #' + tripId + ' created on Node ' + node
    );
    const data = response.request().postDataJSON();
    expect(data.draft.pickupAt).toBe(day + (node === 2 ? 'T00:00:00.000000' : 'T00:00:12.000000'));
    expect(data.draft.dropoffAt).toBe(day + (node === 2 ? 'T00:15:00.000000' : 'T00:00:49.000000'));
    const headers = { origin: new URL(page.url()).origin };
    const retry = await page.request.post('/trips', { data, headers });
    expect((await retry.json()).tripId).toBe(tripId);
    data.draft.distance = '4.00';
    expect((await page.request.post('/trips', { data, headers })).status()).toBe(409);
    await page.reload();
    await expect(page.locator('tbody tr')).toHaveCount(1);
    await expect(page.locator('tbody tr')).toContainText('2.50');
  });
}
