import { randomUUID } from 'node:crypto';
import { expect, type Page } from '@playwright/test';
import { settledPage } from '@contract/settled/page';
import { test } from '../../test/renderer.spec-helpers';
import { scrollToEnd } from '../../test/scroll-box.spec-helpers';
import { saveLook } from '../../test/state-looks.spec-helpers';
import { gotoAtSize, openInWindowOfItsOwn } from '../../test/worker-start.spec-helpers';

const SIZES = [
  { name: 'desktop', width: 1440, height: 900 },
  { name: 'phone', width: 390, height: 844 },
] as const;
const SCHEMES = ['light', 'dark'] as const;
/** A title of 80 characters and a goal of some sentences, as a person can write them. */
const LONG_MILESTONE_TITLE = 'Move every saved report and scheduled export to the new storage service, all at once';
const LONG_MILESTONE_GOAL =
  'Every saved report and every scheduled export is stored in the new service, with the same names and the same owners. The old storage is read only until the last export has run there.';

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

      const progress = page.getByRole('region', { name: 'Milestone progress' });
      const remove = await progress.getByRole('button', { name: 'Delete backlog' }).boundingBox();
      expect(remove).not.toBeNull();
      if (size.name === 'desktop') {
        const pause = await progress.getByRole('button', { name: 'Pause' }).boundingBox();
        expect(Math.abs(pause!.y - remove!.y)).toBeLessThan(8);
      } else {
        expect(remove!.height).toBeGreaterThanOrEqual(40);
        expect(remove!.width).toBeGreaterThanOrEqual(40);
      }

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

test('picking another backlog in the header on a backlog page shows that backlog in every part, and Back shows the first again', async ({
  page,
}) => {
  await gotoAtSize(page, '/backlogs/swarmloop?milestone=1', { width: 1440, height: 900 });
  await settledPage(page);
  const pill = (on: Page) => on.getByRole('group', { name: 'Milestone' }).getByRole('button', { name: /^M1 ·/ });
  await expect(pill(page)).toBeVisible();
  await expect(page.getByText('Task f95').first()).toBeVisible();
  await expect(page.getByText('Task f130')).toHaveCount(0);

  await page.getByRole('banner').getByRole('button', { name: 'swarmloop', exact: true }).click();
  await page.getByRole('menuitem', { name: 'backlog-02', exact: true }).click();
  await settledPage(page);

  await expect(page).toHaveURL(/\/backlogs\/backlog-02$/);
  await expect(page.getByRole('banner').getByRole('button', { name: 'backlog-02', exact: true })).toBeVisible();
  await expect(page.getByRole('heading', { level: 1, name: 'Reports' })).toBeVisible();
  await expect(page.getByRole('region', { name: 'Milestone progress' })).toContainText('0 of 9 merged');
  await expect(page.getByText('Task f130').first()).toBeVisible();
  for (const title of ['Task f95', 'Task f121', 'Task f123', 'Task f124']) {
    await expect(page.getByText(title)).toHaveCount(0);
  }
  const repositories = page.getByRole('region', { name: 'Repositories' });
  await expect(repositories.getByText('shop', { exact: true })).toBeVisible();
  await expect(repositories.getByText('inshop-api', { exact: true })).toHaveCount(0);
  const milestones = page.getByRole('navigation', { name: 'Milestones' });
  await expect(milestones.getByRole('link', { name: /Reports/ })).toBeVisible();
  await expect(milestones.getByRole('link', { name: /Record what the legacy system does/ })).toHaveCount(0);

  await milestones.getByRole('link', { name: /Foundations/ }).click();
  await expect(page).toHaveURL(/\/backlogs\/backlog-02\?milestone=0$/);
  await expect(page.getByRole('heading', { level: 1, name: 'Foundations' })).toBeVisible();
  await settledPage(page);

  await page.goBack();
  await page.goBack();
  await expect(page).toHaveURL(/\/backlogs\/swarmloop\?milestone=1$/);
  await expect(page.getByRole('banner').getByRole('button', { name: 'swarmloop', exact: true })).toBeVisible();
  await expect(
    page.getByRole('region', { name: 'Repositories' }).getByText('inshop-api', { exact: true }),
  ).toBeVisible();
  await expect(pill(page)).toBeVisible();
  await expect(page.getByRole('heading', { level: 1, name: 'Record what the legacy system does' })).toBeVisible();
  await expect(page.getByRole('region', { name: 'Milestone progress' })).toContainText('10 of 22 merged');
  await expect(page.getByText('Task f95').first()).toBeVisible();
  await expect(page.getByText('Task f130')).toHaveCount(0);
  await expect(milestones.getByRole('link', { name: /Record what the legacy system does/ })).toBeVisible();
  await expect(milestones.getByRole('link', { name: /The rewrite/ })).toBeVisible();
  await expect(milestones.getByRole('link', { name: /Reports/ })).toHaveCount(0);
  await settledPage(page);
});

test('links the newest report in the milestone card, and nowhere else', async ({ page }) => {
  await page.goto('/backlogs/swarmloop');
  await settledPage(page);
  const link = page.getByRole('region', { name: 'Milestone progress' }).getByRole('link', {
    name: 'Newest report of Task f140',
  });
  await expect(link).toHaveCount(1);
  await expect(page.getByRole('link', { name: /^Newest report of/ })).toHaveCount(1);
  await expect(link).toHaveAttribute('href', '/runs/run-f140/reports');

  await link.click();

  await expect(page).toHaveURL(/\/runs\/run-f140\/reports$/);
  await expect(
    page.frameLocator('iframe[title="Report of npm run test:browser"]').getByRole('heading', { name: 'Test report' }),
  ).toBeVisible();
  await settledPage(page);
});

/**
 * The add-repository and new-backlog dialogs read the project list and the remote list when they open. The fixture serves
 * neither, and a 404 of a page request fails the settled rule, so both lists are answered here.
 */
async function answerCheckoutLists(page: Page): Promise<void> {
  await page.route('**/swarmloop-api/checkouts/projects', (route) =>
    route.fulfill({
      json: { projects: ['inshop-api', 'inshop-admin', 'inshop-legacy', 'inshop-docs', 'inshop-payments-legacy'] },
    }),
  );
  await page.route('**/swarmloop-api/checkouts/remote', (route) =>
    route.fulfill({
      json: {
        // One cloned repository is listed, so the picker does not say that none is listed (it is not an option).
        repositories: [
          {
            host: 'github',
            owner: 'inshop',
            name: 'inshop-docs',
            visibility: 'private',
            defaultBranch: 'main',
            cloned: true,
          },
        ],
        owners: [{ host: 'github', login: 'inshop', kind: 'organization' }],
        reason: null,
        allowedNames: [],
        loading: false,
        error: null,
      },
    }),
  );
}

/**
 * Picks one project in the open dialog's Projects list, as a person does.
 * The list stays open after a pick (the picker closes nothing on select), so the box is opened only when it is closed.
 */
async function pickProject(page: Page, name: string): Promise<void> {
  const projects = page.getByRole('combobox', { name: 'Projects' });
  if ((await projects.getAttribute('aria-expanded')) !== 'true') {
    await projects.click();
  }
  await page.getByRole('listbox').getByRole('option', { name }).click();
}

/**
 * Answers the reads of the swarmloop backlog whose address matches the route with the given fields replaced. The rewrite runs
 * in the page, where the browser asks for it: the test runs on a host that does not know the app's name.
 */
async function answerSwarmloopRead(page: Page, route: string, fields: Record<string, unknown>): Promise<void> {
  await page.addInitScript(
    ({ route, fields }) => {
      const read = window.fetch.bind(window);
      window.fetch = async (input, init) => {
        const response = await read(input, init);
        const url = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url;
        if (!new RegExp(`/swarmloop-api${route}`).test(url)) return response;
        const body = (await response.json()) as Record<string, unknown>;
        return new Response(JSON.stringify({ ...body, ...fields }), response);
      };
    },
    { route, fields },
  );
}

/**
 * Makes the swarmloop backlog show an active milestone that has not started: every task of M1 waits, and the milestone's block
 * has no start time and no merged or running task. The rewrite runs in the page, where the browser asks for the reads.
 */
async function showActiveNotStarted(page: Page): Promise<void> {
  await page.addInitScript(() => {
    type Row = Record<string, unknown>;
    type Pick = Row & { number: number; block: Row };
    type Scope = Row & { milestones: Pick[] };
    const read = window.fetch.bind(window);
    const idle = {
      money: { total: { usd: 0, tasksUsd: 0, plannerUsd: 0, ms: null }, epic: null, subtask: null },
      tasks: { merged: 0, running: 0, waiting: 22, total: 22, percent: 0, epics: 0, subtasks: 0 },
      time: {
        startedAt: null,
        endAt: null,
        finished: false,
        elapsedMs: null,
        leftMs: null,
        percentOfTime: null,
        noEstimate: null,
      },
    };
    const none = { sinceMergeMs: null, lastMergeAt: null };
    const waiting = {
      status: 'waiting',
      runKey: null,
      run: null,
      step: null,
      usd: 0,
      elapsedMs: 0,
      etaMs: null,
      mergeRequests: [],
      mergedAt: null,
      merged: {},
      subtaskCounts: null,
    };
    window.fetch = async (input, init) => {
      const response = await read(input, init);
      const url = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url;
      const answer = (value: unknown) => new Response(JSON.stringify(value), response);
      if (/\/swarmloop-api\/backlogs\/swarmloop(\?|$)/.test(url)) {
        const view = (await response.json()) as { tasks: Row[]; milestones: Row[] };
        const tasks = view.tasks
          .filter((task) => task.milestone === 1)
          .slice(0, 22)
          .map((task) => ({ ...task, ...waiting }));
        const milestones = view.milestones.map((one) =>
          one.number === 1 ? { ...one, etaMs: null, cost: { usd: 0, tasksUsd: 0, plannerUsd: 0 } } : one,
        );
        return answer({ ...view, tasks, milestones });
      }
      if (/\/swarmloop-api\/backlog-figures(\?|$)/.test(url)) {
        const view = (await response.json()) as { backlogs: (Row & { scope: Scope })[] };
        const backlogs = view.backlogs.map((entry) =>
          entry.backlog === 'swarmloop'
            ? {
                ...entry,
                scope: {
                  ...entry.scope,
                  ...none,
                  milestones: entry.scope.milestones.map((pick) =>
                    pick.number === 1 ? { ...pick, block: { ...pick.block, ...idle } } : pick,
                  ),
                },
              }
            : entry,
        );
        return answer({ ...view, backlogs });
      }
      return response;
    };
  });
}

/**
 * The planner's conversation for the planner-panel looks: filler first and the drawn exchange last, so that once the log is
 * scrolled to its end the reply stands right above the field or the chip. The fixture's single message is replaced by these.
 */
const PLANNER_CONVERSATION = [
  ['person', 'Start with the checkout page.', '2026-01-01T10:05:00.000Z'],
  ['planner', 'I can start with the cart summary. Which step comes first for a guest?', '2026-01-01T10:06:00.000Z'],
  ['person', 'Guests check out without an account, so the address step comes first.', '2026-01-01T10:20:00.000Z'],
  ['planner', 'Noted. The guest path needs an email address and a delivery address.', '2026-01-01T10:21:00.000Z'],
  ['person', 'Keep the saved addresses for signed-in people only.', '2026-01-01T10:35:00.000Z'],
  ['planner', 'Agreed. Saved addresses wait until the account tasks are done.', '2026-01-01T10:36:00.000Z'],
  ['person', 'Which payment methods do we take at launch?', '2026-01-01T10:50:00.000Z'],
  ['planner', 'Cards first. Wallets can follow once the card flow is proven.', '2026-01-01T10:51:00.000Z'],
  ['person', 'Plan the checkout: card payments first, then the saved addresses.', '2026-01-01T11:00:00.000Z'],
  [
    'planner',
    'I propose milestone M3 with six tasks. The card form and the payment request come first, because every later task uses them.',
    '2026-01-01T11:01:00.000Z',
  ],
].map(([author, text, createdAt], index) => ({
  id: index + 1,
  author,
  kind: 'message',
  text,
  proposes: null,
  offers: [],
  createdAt,
}));

for (const size of SIZES) {
  for (const scheme of SCHEMES) {
    test(`the queued milestone with Delete, saved as a look on a ${size.name} in ${scheme}`, async ({
      page,
    }, testInfo) => {
      await page.emulateMedia({ colorScheme: scheme });
      await gotoAtSize(page, '/backlogs/swarmloop?milestone=2', { width: size.width, height: size.height });
      await settledPage(page);
      await expect(page.getByRole('button', { name: 'Delete M2' })).toBeVisible();
      await saveLook(page, testInfo, { page: 'backlogs', state: 'queued-milestone', scheme, ...size });
    });

    test(`the active milestone that has not started, saved as a look on a ${size.name} in ${scheme}`, async ({
      page,
    }, testInfo) => {
      await page.emulateMedia({ colorScheme: scheme });
      await showActiveNotStarted(page);
      await gotoAtSize(page, '/backlogs/swarmloop?milestone=1', { width: size.width, height: size.height });
      await settledPage(page);
      await expect(page.getByRole('button', { name: 'Delete M1' })).toBeVisible();
      await saveLook(page, testInfo, { page: 'backlogs', state: 'active-not-started', scheme, ...size });
    });

    test(`the new milestone dialog, saved as a look on a ${size.name} in ${scheme}`, async ({ page }, testInfo) => {
      await page.emulateMedia({ colorScheme: scheme });
      await gotoAtSize(page, '/backlogs/swarmloop?milestone=1', { width: size.width, height: size.height });
      await settledPage(page);
      if (size.name === 'phone') await page.getByRole('button', { name: 'Open the list of milestones' }).click();
      await page.getByRole('button', { name: '+ New', exact: true }).click();
      const dialog = page.getByRole('dialog', { name: 'New milestone' });
      await dialog.getByLabel('Title').fill(LONG_MILESTONE_TITLE);
      await dialog.getByLabel('Goal').fill(LONG_MILESTONE_GOAL);
      await settledPage(page);
      await expect(dialog).toBeVisible();
      await expect(dialog.getByLabel('Title')).toHaveValue(LONG_MILESTONE_TITLE);
      await saveLook(page, testInfo, { page: 'backlogs', state: 'new-milestone', scheme, ...size });
      await expect(dialog).toBeVisible();
      await expect(dialog.getByLabel('Goal')).toHaveValue(LONG_MILESTONE_GOAL);
    });

    test(`a task held in a drag, saved as a look on a ${size.name} in ${scheme}`, async ({ page }, testInfo) => {
      await page.emulateMedia({ colorScheme: scheme });
      await gotoAtSize(page, '/backlogs/swarmloop?milestone=1', { width: size.width, height: size.height });
      await settledPage(page);
      const handle = page.getByRole('button', { name: /^Move Task f150 waits/ });
      await handle.scrollIntoViewIfNeeded();
      const from = await handle.boundingBox();
      if (from === null) throw new Error('the handle is not on the page');
      await page.mouse.move(from.x + from.width / 2, from.y + from.height / 2);
      await page.mouse.down();
      // The look is taken at the top of the page, so the held task is carried there, then onto its place.
      await page.evaluate(() => window.scrollTo(0, 0));
      // On a desktop the place is a milestone of the list; on a phone the list is in its drawer, so it is the Backlog items pill.
      const place =
        size.name === 'desktop'
          ? page.getByRole('navigation', { name: 'Milestones' }).getByRole('listitem').filter({ hasText: 'M18 · ' })
          : page.getByRole('group', { name: 'Milestone' }).getByRole('button', { name: /^Backlog items/ });
      const to = await place.boundingBox();
      if (to === null) throw new Error('the place is not on the page');
      await page.mouse.move(to.x + to.width / 2, to.y + to.height / 2, { steps: 5 });
      await expect(place).toHaveAttribute('data-drag-over', '');
      await expect(page.getByTestId('held-title')).toBeVisible();
      await expectHeldClearOf(page, place);
      await saveLook(page, testInfo, { page: 'backlogs', state: 'drag', scheme, ...size });
      await expect(place).toHaveAttribute('data-drag-over', '');
      await expectHeldClearOf(page, place);
      // Released outside every place, so nothing moves.
      await page.mouse.move(2, 2);
      await page.mouse.up();
    });

    test(`the hovered Delete backlog, saved as a look on a ${size.name} in ${scheme}`, async ({ page }, testInfo) => {
      await page.emulateMedia({ colorScheme: scheme });
      await gotoAtSize(page, '/backlogs/swarmloop', { width: size.width, height: size.height });
      await settledPage(page);
      await page.getByRole('button', { name: 'Delete backlog' }).hover();
      await expect(page.getByRole('tooltip', { name: 'Delete backlog' })).toBeVisible();
      await saveLook(page, testInfo, { page: 'backlogs', state: 'delete-hover', scheme, ...size });
    });

    test(`the confirm of deleting a queued milestone, saved as a look on a ${size.name} in ${scheme}`, async ({
      page,
    }, testInfo) => {
      await page.emulateMedia({ colorScheme: scheme });
      await gotoAtSize(page, '/backlogs/swarmloop?milestone=2', { width: size.width, height: size.height });
      await settledPage(page);
      await page.getByRole('button', { name: 'Delete M2' }).click();
      await expect(page.getByText('Delete M2 · The rewrite?')).toBeVisible();
      await saveLook(page, testInfo, { page: 'backlogs', state: 'delete-dialog', scheme, ...size });
    });
  }
}

for (const size of SIZES) {
  for (const scheme of SCHEMES) {
    test(`the planner panel of a backlog, saved as a look on a ${size.name} in ${scheme}`, async ({
      page,
    }, testInfo) => {
      await page.emulateMedia({ colorScheme: scheme });
      await answerSwarmloopRead(page, '/backlogs/swarmloop/messages(\\?|$)', { messages: PLANNER_CONVERSATION });
      await gotoAtSize(page, '/backlogs/swarmloop?planner=swarmloop', { width: size.width, height: size.height });
      await settledPage(page);
      await expect(page.getByRole('textbox', { name: 'Message to the planner' })).toBeVisible();
      const reply = page.getByText('I propose milestone M3');
      await scrollToEnd(reply);
      await expect(reply).toBeVisible();
      await saveLook(page, testInfo, { page: 'backlogs', state: 'planner-panel', scheme, ...size });
    });

    test(`the planner panel about a task, saved as a look on a ${size.name} in ${scheme}`, async ({
      page,
    }, testInfo) => {
      await page.emulateMedia({ colorScheme: scheme });
      await answerSwarmloopRead(page, '/backlogs/swarmloop/messages(\\?|$)', { messages: PLANNER_CONVERSATION });
      await gotoAtSize(page, '/backlogs/swarmloop?planner=swarmloop&about=f125', {
        width: size.width,
        height: size.height,
      });
      await settledPage(page);
      await expect(page.getByText('about f125')).toBeVisible();
      const reply = page.getByText('I propose milestone M3');
      await scrollToEnd(reply);
      await expect(reply).toBeVisible();
      await saveLook(page, testInfo, { page: 'backlogs', state: 'planner-panel-about-task', scheme, ...size });
    });
  }
}

for (const size of SIZES) {
  for (const scheme of SCHEMES) {
    test(`the add-repository dialog, saved as a look on a ${size.name} in ${scheme}`, async ({ page }, testInfo) => {
      await page.emulateMedia({ colorScheme: scheme });
      await answerCheckoutLists(page);
      await gotoAtSize(page, '/backlogs/swarmloop', { width: size.width, height: size.height });
      await settledPage(page);
      await page.getByRole('button', { name: 'Add a repository' }).click();
      await expect(page.getByRole('dialog', { name: 'Add a repository' })).toBeVisible();
      await pickProject(page, 'inshop-payments-legacy');
      // The pick keeps the Projects list open; Escape closes that list alone, as the drawing has it closed.
      await page.keyboard.press('Escape');
      await settledPage(page);
      await saveLook(page, testInfo, { page: 'backlogs', state: 'add-repository-dialog', scheme, ...size });
    });

    test(`the new backlog dialog, saved as a look on a ${size.name} in ${scheme}`, async ({ page }, testInfo) => {
      await page.emulateMedia({ colorScheme: scheme });
      await answerCheckoutLists(page);
      await gotoAtSize(page, '/backlogs/swarmloop', { width: size.width, height: size.height });
      await settledPage(page);
      await page.getByRole('banner').getByRole('button', { name: 'swarmloop', exact: true }).click();
      await page.getByRole('menuitem', { name: '+ New backlog' }).click();
      await expect(page.getByRole('dialog', { name: 'New backlog' })).toBeVisible();
      await page.getByRole('dialog', { name: 'New backlog' }).getByLabel('Name').fill('inshop rewrite');
      await pickProject(page, 'inshop-api');
      await pickProject(page, 'inshop-admin');
      await pickProject(page, 'inshop-legacy');
      await pickProject(page, 'inshop-docs');
      // The picks keep the Projects list open, and its popup covers the rows; Escape closes that list alone.
      await page.keyboard.press('Escape');
      await page.getByRole('group', { name: 'inshop-legacy' }).getByRole('checkbox').check();
      await settledPage(page);
      await saveLook(page, testInfo, { page: 'backlogs', state: 'new-backlog-dialog', scheme, ...size });
    });

    test(`the repository access menu, saved as a look on a ${size.name} in ${scheme}`, async ({ page }, testInfo) => {
      await page.emulateMedia({ colorScheme: scheme });
      await gotoAtSize(page, '/backlogs/swarmloop', { width: size.width, height: size.height });
      await settledPage(page);
      await page.getByRole('button', { name: 'Access of inshop-legacy' }).click();
      await expect(page.getByRole('menuitemcheckbox', { name: 'Read only' })).toHaveAttribute('aria-checked', 'true');
      await settledPage(page);
      await saveLook(page, testInfo, { page: 'backlogs', state: 'repository-access-menu', scheme, ...size });
    });
  }
}

test('deleting a queued milestone with two tasks drops it on a second open page without a reload', async ({ page }) => {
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
  const pill = (on: Page) => on.getByRole('group', { name: 'Milestone' }).getByRole('button', { name: /^M2 ·/ });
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

test('dragging an Up next row holds its title, outlines the place it would land on and drops nothing outside any place', async ({
  page,
}) => {
  await gotoAtSize(page, '/backlogs/swarmloop?milestone=1', { width: 1440, height: 900 });
  await settledPage(page);
  const centre = async (target: ReturnType<Page['locator']>) => {
    const box = await target.boundingBox();
    if (box === null) throw new Error('the place is not on the page');
    return { x: box.x + box.width / 2, y: box.y + box.height / 2, box };
  };
  const row = page.getByRole('navigation', { name: 'Milestones' }).getByRole('listitem').filter({ hasText: 'M20 · ' });
  const pill = page.getByRole('group', { name: 'Milestone' }).getByRole('button', { name: /^Backlog items/ });
  const held = page.getByTestId('held-title');

  const handle = page.getByRole('button', { name: /^Move Task f150 waits/ });
  await handle.scrollIntoViewIfNeeded();
  const from = await centre(handle);
  await page.mouse.move(from.x, from.y);
  await page.mouse.down();
  const to = await centre(row);
  await page.mouse.move(to.x, to.y, { steps: 5 });

  await expect(held).toContainText('Task f150 waits');
  await expect(row).toHaveAttribute('data-drag-over', '');
  const box = await held.boundingBox();
  if (box === null) throw new Error('the held title is not on the page');
  const apart =
    box.y + box.height <= to.box.y ||
    box.y >= to.box.y + to.box.height ||
    box.x + box.width <= to.box.x ||
    box.x >= to.box.x + to.box.width;
  expect(apart).toBe(true);

  // The pills are at the top of the page: the held task is carried there.
  await page.evaluate(() => window.scrollTo(0, 0));
  const onPill = await centre(pill);
  await page.mouse.move(onPill.x, onPill.y, { steps: 5 });
  await expect(pill).toHaveAttribute('data-drag-over', '');
  await expect(pill).toHaveCSS('outline-width', '2px');
  await expect(pill).toHaveCSS('outline-style', 'solid');
  await expect(row).not.toHaveAttribute('data-drag-over', '');

  await page.mouse.move(700, 20, { steps: 5 });
  await page.mouse.up();
  await expect(held).toHaveCount(0);
  await expect(pill).not.toHaveAttribute('data-drag-over', '');
  await expect(page.getByText('Task f121').first()).toBeVisible();
});

/** The held title's box and the marked place's box do not intersect. */
async function expectHeldClearOf(page: Page, place: ReturnType<Page['locator']>): Promise<void> {
  const held = await page.getByTestId('held-title').boundingBox();
  const to = await place.boundingBox();
  if (held === null || to === null) throw new Error('the held title or its place is not on the page');
  const apart =
    held.y + held.height <= to.y ||
    held.y >= to.y + to.height ||
    held.x + held.width <= to.x ||
    held.x >= to.x + to.width;
  expect(apart).toBe(true);
}
