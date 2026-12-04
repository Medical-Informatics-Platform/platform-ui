import { expect, test } from './fixtures';
import {
  addStandardScalerColumn,
  addVariable,
  assignRole,
  goToAlgorithms,
  goToDataHandling,
  openNewStudio,
} from './studio';

/**
 * A created column assigned to a role must not outlive the transformation that
 * writes it: removing the scaler step prunes the role. The assignable pool
 * re-inclusion for saved analyses must not keep a deleted column alive.
 */
test('removing the transformation drops created-column roles', async ({ page }) => {
  await openNewStudio(page);
  await addVariable(page, 'Age');
  await addVariable(page, 'MMSE');
  await goToDataHandling(page);

  await addStandardScalerColumn(page, ['Age', 'MMSE']);
  await expect(page.locator('app-standard-scaler-source .standard-scaler-source-applied-code'))
    .toHaveText('age_scaled, mmse_scaled');

  await goToAlgorithms(page);
  // assignRole clicks the per-row role radio; it works for created columns too.
  await assignRole(page, 'age_scaled', 'Outcome');
  await assignRole(page, 'mmse_scaled', 'Predictor');

  // Backward moves use the wizard step buttons: on the algorithms page the header
  // CTA is the run button, not a continue link.
  await page.locator('nav').getByRole('button', { name: /Data Handling/ }).click();
  await expect(page.getByRole('heading', { name: 'Data Handling Pipeline' })).toBeVisible();
  await page.getByRole('button', { name: 'Remove Step' }).click();

  await page.locator('nav').getByRole('button', { name: /Algorithm Selection/ }).click();
  await expect(page.getByRole('heading', { name: 'Algorithm', exact: true })).toBeVisible();
  await expect(page.getByRole('button', { name: /Remove age_scaled from outcome/ })).toHaveCount(0);
  await expect(page.getByRole('button', { name: /Remove mmse_scaled from predictors/ })).toHaveCount(0);
});
