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
  await page.getByRole('spinbutton', { name: 'Drop-off location ID', exact: true }).fill('999');
  await page.getByRole('button', { name: 'Search' }).click();
  await expect(page.getByRole('heading', { name: 'No trips found' })).toBeVisible();
  await page.goto('/?page=0');
  await expect(page.getByRole('alert')).toContainText('Page must be between');
  await page.getByRole('link', { name: 'Try again' }).click();
  await expect(page.locator('tbody tr')).toHaveCount(20);
});

test('opens trip details on a narrow screen and starts the next draft empty', async ({ page }) => {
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
  await expect(draft.getByRole('button', { name: 'Save trip' })).toBeDisabled();
});

test('validates a trip and clears feedback when the user corrects the fields', async ({ page }) => {
  await page
    .getByRole('main')
    .getByRole('button', { name: /New trip/ })
    .click();
  const dialog = page.getByRole('dialog');
  const validate = dialog.getByRole('button', { name: 'Validate trip' });
  const status = dialog.getByRole('status');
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
  await expect(dialog.getByRole('button', { name: 'Save trip' })).toBeDisabled();
});
