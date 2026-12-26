import { randomUUID } from 'node:crypto';
import { expect, type Page } from '@playwright/test';
import { settledPage } from '@contract/settled/page';
import { test } from '../../test/renderer.spec-helpers';
import { saveLook } from '../../test/state-looks.spec-helpers';
import { gotoAtSize, openInWindowOfItsOwn } from '../../test/worker-start.spec-helpers';

const SIZES = [
  { name: 'desktop', width: 1440, height: 900 },
  { name: 'phone', width: 390, height: 844 },
] as const;
const SCHEMES = ['light', 'dark'] as const;

test('the backlog page shows the fixture tasks of the active milestone in several states', async ({ page }) => {
  await page.goto('/backlogs/swarmloop');
  await settledPage(page);
  for (const title of ['Task f95', 'Task f121', 'Task f123', 'Task f124']) {
    await expect(page.getByText(title).first()).toBeVisible();
  }
  await settledPage(page);
});

test('the Merged section shows five merged tasks latest first, folds the rest and opens the merged epic without a bar', async ({
  page,
}) => {
  await page.goto('/backlogs/swarmloop');
  await settledPage(page);
  const merged = page.getByRole('region', { name: 'MERGED' });
  await expect(merged).toBeVisible();
  const titles = merged.getByRole('link', { name: /^Task f14\d/ });
  await expect(titles).toHaveText(['Task f140', 'Task f141', 'Task f142', 'Task f143', 'Task f144']);

  await merged.getByRole('button', { name: 'Show 5 more merged' }).click();
  await expect(titles).toHaveText([
    'Task f140',
    'Task f141',
    'Task f142',
    'Task f143',
    'Task f144',
    'Task f145',
    'Task f146',
  ]);
  await settledPage(page);
  await expect(merged.getByRole('button', { name: /more merged$/ })).toHaveCount(0);

  await expect(merged.getByText('3 subtasks · 3 merged')).toBeVisible();
  await expect(merged.getByRole('img', { name: 'Subtasks' })).toHaveCount(0);
  await merged.getByRole('button', { name: 'Show subtasks of Task f140' }).click();
  await expect(merged.getByRole('button', { name: '✓ 3 merged' })).toBeVisible();
  await settledPage(page);
  await merged.getByRole('button', { name: '✓ 3 merged' }).click();
  await expect(merged.getByRole('link', { name: 'Write the model' })).toBeVisible();
  await settledPage(page);
  await expect(merged.getByRole('img', { name: 'Subtasks' })).toHaveCount(0);
});

for (const size of SIZES) {
  for (const scheme of SCHEMES) {
    test(`the backlog page on a ${size.name} in ${scheme} shows its parts, ${size.name === 'desktop' ? 'the heading beside the card' : 'the heading and the card stacked'}, and cuts nothing`, async ({
      page,
    }) => {
      await page.emulateMedia({ colorScheme: scheme });
      await gotoAtSize(page, '/backlogs/swarmloop', { width: size.width, height: size.height });
      await settledPage(page);
      await expect(page.getByRole('heading', { level: 1, name: 'Record what the legacy system does' })).toBeVisible();

      await expect(page.getByRole('banner').getByRole('button', { name: 'swarmloop', exact: true })).toBeVisible();
      await expect(page.getByRole('group', { name: 'Backlog' })).toHaveCount(0);
      await expect(page.getByRole('group', { name: 'Milestone' })).toBeVisible();
      await expect(page.getByRole('region', { name: 'Milestone progress' })).toBeVisible();
      await expect(page.getByRole('region', { name: 'Repositories' })).toBeVisible();
      await expect(page.getByRole('tab', { name: /^Tasks/ })).toBeVisible();
      await expect(page.getByRole('tab', { name: 'Planner chat' })).toBeVisible();
      for (const section of ['RUNNING', 'UP NEXT', 'MERGED']) {
        await expect(page.getByRole('region', { name: section })).toBeVisible();
      }

      const heading = await page.getByRole('region', { name: 'Milestone heading' }).boundingBox();
      const card = await page.getByRole('region', { name: 'Milestone progress' }).boundingBox();
      expect(heading).not.toBeNull();
      expect(card).not.toBeNull();
      if (size.name === 'desktop') {
        expect(card!.x).toBeGreaterThanOrEqual(heading!.x + heading!.width - 1);
        expect(card!.y).toBeLessThan(heading!.y + heading!.height);
      } else {
        expect(card!.y).toBeGreaterThanOrEqual(heading!.y + heading!.height - 1);
      }
      expect(card!.x + card!.width).toBeLessThanOrEqual(size.width);

      const overflow = await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth);
      expect(overflow).toBeLessThanOrEqual(0);

      // One read for the three sections: a call per section makes the test slow on a busy machine.
      const boxes = await page
        .locator('section[aria-label="RUNNING"], section[aria-label="UP NEXT"], section[aria-label="MERGED"]')
        .evaluateAll((sections) =>
          sections.map((section) => {
            const { x, y, width, height } = section.getBoundingClientRect();
            return { x, y: y + window.scrollY, width, height };
          }),
        );
      expect(boxes).toHaveLength(3);
      boxes.forEach((box, index) => {
        expect(box.x).toBeGreaterThanOrEqual(0);
        expect(box.x + box.width).toBeLessThanOrEqual(size.width);
        if (index > 0) {
          expect(box.y).toBeGreaterThanOrEqual(boxes[index - 1].y + boxes[index - 1].height - 1);
        }
      });
    });
  }
}

test('the Planner is a drawer over the page, and a click on the backdrop closes it and keeps the page', async ({
  page,
}) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.goto('/backlogs/backlog-02?planner=');
  await settledPage(page);
  const message = page.getByRole('textbox', { name: 'Message to the planner' });
  await expect(message).toBeVisible();

  await page.locator('.MuiBackdrop-root').click({ position: { x: 100, y: 450 } });

  await expect(message).toBeHidden();
  await expect(page).toHaveURL(/\/backlogs\/backlog-02(\?(?!.*planner).*)?$/);
  await settledPage(page);
  await expect(page.getByRole('navigation', { name: 'Milestones' })).toBeVisible();
  await settledPage(page);
});

test('links the newest report beside the Requirements heading', async ({ page }) => {
  await page.goto('/backlogs/swarmloop');
  await settledPage(page);
  const link = page.getByRole('link', { name: 'Newest report of Task f95' });
  await expect(link).toHaveCount(1);
  await expect(link).toHaveAttribute('href', '/runs/run-working/reports');

  await link.click();

  await expect(page).toHaveURL(/\/runs\/run-working\/reports$/);
  await expect(
    page.frameLocator('iframe[title="Report of npm run test:browser"]').getByRole('heading', { name: 'Test report' }),
  ).toBeVisible();
  await settledPage(page);
});

for (const size of SIZES) {
  for (const scheme of SCHEMES) {
    test(`the backlog page with its requirements open, saved as a look on a ${size.name} in ${scheme}`, async ({
      page,
    }, testInfo) => {
      await page.emulateMedia({ colorScheme: scheme });
      await gotoAtSize(page, '/backlogs/swarmloop', { width: size.width, height: size.height });
      await settledPage(page);
      await page.getByRole('button', { name: 'Requirements (9)' }).click();
      await expect(page.getByText('Requirement 1', { exact: true })).toBeVisible();
      await settledPage(page);
      await saveLook(page, testInfo, { page: 'backlogs', state: 'requirements-open', scheme, ...size });
    });
  }
}

/**
 * The fixture backlog belongs to another person; the look of a queued milestone is the owner's, who has Delete. The
 * answer changes in the page, where the browser asks for it: the test runs on a host that does not know the app's name.
 */
async function ownTheBacklog(page: Page): Promise<void> {
  await page.addInitScript(() => {
    const read = window.fetch.bind(window);
    window.fetch = async (input, init) => {
      const response = await read(input, init);
      const url = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url;
      if (!/\/swarmloop-api\/backlogs\/swarmloop\?/.test(url)) return response;
      const view = (await response.json()) as Record<string, unknown>;
      return new Response(JSON.stringify({ ...view, owner: 'fixture' }), response);
    };
  });
}

for (const size of SIZES) {
  for (const scheme of SCHEMES) {
    test(`the queued milestone with Delete, saved as a look on a ${size.name} in ${scheme}`, async ({
      page,
    }, testInfo) => {
      await page.emulateMedia({ colorScheme: scheme });
      await ownTheBacklog(page);
      await gotoAtSize(page, '/backlogs/swarmloop?milestone=2', { width: size.width, height: size.height });
      await settledPage(page);
      await expect(page.getByRole('button', { name: 'Delete M2' })).toBeVisible();
      await saveLook(page, testInfo, { page: 'backlogs', state: 'queued-milestone', scheme, ...size });
    });

    test(`the confirm of deleting a queued milestone, saved as a look on a ${size.name} in ${scheme}`, async ({
      page,
    }, testInfo) => {
      await page.emulateMedia({ colorScheme: scheme });
      await ownTheBacklog(page);
      await gotoAtSize(page, '/backlogs/swarmloop?milestone=2', { width: size.width, height: size.height });
      await settledPage(page);
      await page.getByRole('button', { name: 'Delete M2' }).click();
      await expect(page.getByText('Delete M2 · The rewrite?')).toBeVisible();
      await saveLook(page, testInfo, { page: 'backlogs', state: 'delete-dialog', scheme, ...size });
    });
  }
}

test('deleting a proposed milestone with two tasks drops it on a second open page without a reload', async ({
  page,
}) => {
  const url = `/backlogs/drop-${randomUUID()}?milestone=2`;
  // The page reads a backlog only once its figures list it, and the fixture lists a backlog once it was read: the page
  // reads it here, as the test host does not know the app's name.
  await page.goto('/backlogs/swarmloop');
  await settledPage(page);
  await page.evaluate(
    async (path) => {
      await window.fetch(path);
    },
    `/swarmloop-api${url.slice(0, url.indexOf('?'))}`,
  );
  // Each page has a window of its own; the page that is clicked is the one in front.
  const second = await openInWindowOfItsOwn(page.context());
  await second.goto(url);
  await settledPage(second);
  const pill = (on: Page) => on.getByRole('group', { name: 'Milestone' }).getByRole('button', { name: /^M2/ });
  await expect(pill(second)).toBeVisible();
  await expect(second.getByText('Task drop-one')).toBeVisible();
  await expect(second.getByText('Task drop-two')).toBeVisible();
  await page.bringToFront();
  await page.goto(url);
  await settledPage(page);
  await expect(pill(page)).toBeVisible();

  await page.getByRole('button', { name: 'Delete M2' }).click();
  await page.getByRole('button', { name: 'Delete milestone' }).click();

  await expect(page).toHaveURL(/milestone=1/);
  await expect(pill(page)).toHaveCount(0);
  await expect(pill(second)).toHaveCount(0);
  await expect(second.getByText('Task drop-one')).toHaveCount(0);
  await expect(second.getByText('Task drop-two')).toHaveCount(0);
});
