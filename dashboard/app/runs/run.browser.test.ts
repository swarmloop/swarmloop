import { expect, type Locator, type Page, type Route } from '@playwright/test';
import { settledPage } from '@contract/settled/page';
import { test } from '../../test/renderer.spec-helpers';
import { SCHEMES, SIZES, STATES, expectNothingCut } from '../../test/run-page-states.spec-helpers';
import { scrollOffsets, scrollToEnd } from '../../test/scroll-box.spec-helpers';
import { saveLook } from '../../test/state-looks.spec-helpers';
import { gotoAtSize } from '../../test/worker-start.spec-helpers';

type Box = Awaited<ReturnType<Locator['boundingBox']>>;

test('the run page shows its steps and the events of a step', async ({ page }) => {
  await page.goto('/runs/run-working');
  await settledPage(page);
  for (const step of ['requirements', 'implement', 'checks', 'report']) {
    await expect(page.getByText(step, { exact: true }).first()).toBeVisible();
  }
  const implement = page.getByText('implement', { exact: true }).first();
  await readyToPick(implement, 'The implement card');
  await implement.click();
  await settledPage(page);
});

test('the run page shows the events of a step on its Output tab', async ({ page }) => {
  await page.goto('/runs/run-working/implement');
  await settledPage(page);
  const output = page.getByRole('tab', { name: /^Output/ });
  await readyToPick(output, 'The Output tab');
  await output.click();
  await expect(page.getByText('npm').first()).toBeVisible();
  await settledPage(page);
});

test('the run page opens the Planner tab of a step', async ({ page }) => {
  await page.goto('/runs/run-working/implement');
  await settledPage(page);
  const planner = page.getByRole('tab', { name: /^Planner/ });
  await expect(planner, 'The Planner tab is drawn and not yet picked').toHaveAttribute('aria-selected', 'false');
  await readyToPick(planner, 'The Planner tab');
  await planner.click();
  await expect(page.getByText('The plan is ready and implement is working on it.')).toBeVisible();
  await settledPage(page);
});

const REVIEW_LINE = 'code review → implement · 4 times · Code review sent it back: requirements, code';

for (const size of SIZES) {
  test(`the run page draws a line for each return inside its board on a ${size.name}`, async ({ page }) => {
    await gotoAtSize(page, '/runs/run-working', { width: size.width, height: size.height });
    await settledPage(page);

    const lines = page.locator('[data-testid="return-lines"] path[data-return]');
    await expect(lines).toHaveCount(1);
    const board = await page.locator('[data-phase-grid]').locator('..').boundingBox();
    const firstCard = await page.locator('[data-phase] button').first().boundingBox();
    expect(board).not.toBeNull();
    expect(firstCard).not.toBeNull();
    for (const line of await lines.all()) {
      const box = await line.boundingBox();
      expect(box).not.toBeNull();
      expect(box!.x).toBeGreaterThanOrEqual(board!.x - 1);
      expect(box!.y).toBeGreaterThanOrEqual(board!.y - 1);
      expect(box!.x + box!.width).toBeLessThanOrEqual(board!.x + board!.width + 1);
      expect(box!.y + box!.height).toBeLessThanOrEqual(board!.y + board!.height + 1);
      if (size.name === 'desktop') {
        expect(box!.y + box!.height).toBeLessThanOrEqual(firstCard!.y);
      }
    }
    await expect(page.getByLabel(REVIEW_LINE)).toHaveText('code review sent it back×4');
    if (size.name === 'desktop') {
      const label = await page.getByLabel(REVIEW_LINE).boundingBox();
      const bracket = await page.locator('path[data-return="review"]').boundingBox();
      expect(label).not.toBeNull();
      expect(bracket).not.toBeNull();
      const middle = label!.x + label!.width / 2;
      expect(middle).toBeGreaterThanOrEqual(bracket!.x);
      expect(middle).toBeLessThanOrEqual(bracket!.x + bracket!.width);
      expect(label!.y + label!.height / 2).toBeCloseTo(bracket!.y, -1);
    } else {
      const label = await page.getByLabel(REVIEW_LINE).boundingBox();
      const grid = await page.locator('[data-phase-grid]').boundingBox();
      expect(label!.y + label!.height).toBeLessThanOrEqual(grid!.y);
    }
    await page.getByLabel(REVIEW_LINE).hover();
    await settledPage(page);
    await expect(page.getByRole('tooltip')).toHaveText(REVIEW_LINE);
    await settledPage(page);
  });
}

test('picking a run on the left leaves the page and the list where they were, with the focus on the picked row', async ({
  page,
}) => {
  await gotoAtSize(page, '/runs/run-active-01?in=swarmloop', { width: 1440, height: 900 });
  await settledPage(page);
  await expect(page).toHaveURL(/\/runs\/run-active-01$/);
  await page.getByRole('tab', { name: /^Planner/ }).click();
  await expect(page.getByRole('textbox', { name: 'Message to the planner' })).toBeVisible();
  await settledPage(page);
  const picked = page.locator('[data-nav]').filter({ hasText: 'Title of run-active-18' });
  const before = await scrollToEnd(picked);
  expect(before.box).toBeGreaterThan(0);
  expect(before.window).toBeGreaterThan(0);

  await picked.click();

  await expect(page).toHaveURL(/\/runs\/run-active-18$/);
  await expect(page.getByRole('main').getByText('Title of run-active-18', { exact: true }).first()).toBeVisible();
  await settledPage(page);
  expect(await scrollOffsets(picked)).toEqual(before);
  await expect(picked).toBeFocused();
  await settledPage(page);
});

for (const size of SIZES) {
  for (const scheme of SCHEMES) {
    test(`the run page places the board card, the count chip, the returned card, Resources and Started as drawn on a ${size.name} in ${scheme}`, async ({
      page,
    }) => {
      await page.emulateMedia({ colorScheme: scheme });
      await gotoAtSize(page, '/runs/run-working', { width: size.width, height: size.height });
      await settledPage(page);
      await expect(page.getByRole('region', { name: 'Resources' })).toBeVisible();
      await expectNothingCut(page, size);

      const card = page.getByTestId('board-card');
      await expect(card).toBeVisible();
      const cardBox = await card.boundingBox();
      expect(await card.evaluate((element) => getComputedStyle(element).borderTopWidth)).toBe('1px');
      const phaseGrid = page.locator('[data-phase-grid]');
      const returnLine = page.locator('[data-testid="return-lines"] path[data-return]');
      await expect(phaseGrid.first()).toBeVisible();
      await expect(returnLine.first()).toBeVisible();
      for (const inner of [phaseGrid, returnLine]) {
        const box = await inner.first().boundingBox();
        expect(box).not.toBeNull();
        expect(box!.x).toBeGreaterThanOrEqual(cardBox!.x);
        expect(box!.y).toBeGreaterThanOrEqual(cardBox!.y);
        expect(box!.x + box!.width).toBeLessThanOrEqual(cardBox!.x + cardBox!.width);
        expect(box!.y + box!.height).toBeLessThanOrEqual(cardBox!.y + cardBox!.height);
      }
    });

    test(`the run page places the returned card's title and its link on one line as drawn on a ${size.name} in ${scheme}`, async ({
      page,
    }) => {
      await page.emulateMedia({ colorScheme: scheme });
      await gotoAtSize(page, '/runs/run-working', { width: size.width, height: size.height });
      await settledPage(page);
      const titleText = page.getByText('Code review sent it back', { exact: true });
      const linkButton = page.getByRole('button', { name: 'Open the review →' });
      await expect(titleText).toBeVisible();
      await expect(linkButton).toBeVisible();
      const title = await titleText.boundingBox();
      const link = await linkButton.boundingBox();
      expect(title).not.toBeNull();
      expect(link).not.toBeNull();
      expect(Math.abs(title!.y + title!.height / 2 - (link!.y + link!.height / 2))).toBeLessThanOrEqual(
        size.name === 'desktop' ? 8 : 60,
      );
    });

    test(`the run page places the Resources heading above its chart and the Started caption as drawn on a ${size.name} in ${scheme}`, async ({
      page,
    }) => {
      await page.emulateMedia({ colorScheme: scheme });
      await gotoAtSize(page, '/runs/run-working', { width: size.width, height: size.height });
      await settledPage(page);
      const resources = page.getByRole('region', { name: 'Resources' });
      const headingButton = resources.getByRole('button', { name: 'Resources' });
      const chartImage = resources.getByRole('img', { name: 'CPU and memory' });
      await expect(headingButton).toBeVisible();
      await expect(chartImage).toBeVisible();
      const heading = await headingButton.boundingBox();
      const chart = await chartImage.boundingBox();
      expect(heading!.y + heading!.height).toBeLessThanOrEqual(chart!.y);
      await expect(page.getByText('Now', { exact: true })).toBeVisible();
      await expect(page.getByRole('region', { name: 'Images' })).toHaveCount(0);

      const captionText = startedFigure(page).getByText(/^by /);
      await expect(captionText).toBeVisible();
      const caption = await captionText.boundingBox();
      expect(caption!.height).toBeLessThan(24);
    });
  }
}

/** Sets the color scheme, opens the url at the size and returns once the page has settled. */
async function openSettled(
  page: Page,
  url: string,
  size: (typeof SIZES)[number],
  scheme: (typeof SCHEMES)[number],
): Promise<void> {
  await page.emulateMedia({ colorScheme: scheme });
  await gotoAtSize(page, url, { width: size.width, height: size.height });
  await settledPage(page);
}

/** The Started figure of the run page, the one that shows a tooltip when it has focus. */
function startedFigure(page: Page): Locator {
  return page.getByLabel('Figures of the run').locator('div[tabindex="0"]').filter({ hasText: 'Started' });
}

for (const size of SIZES) {
  for (const scheme of SCHEMES) {
    test(`the run page shows the Started tooltip on focus as drawn on a ${size.name} in ${scheme}`, async ({
      page,
    }) => {
      await openSettled(page, '/runs/run-working', size, scheme);
      await startedFigure(page).focus();
      await settledPage(page);
      await expect(page.getByRole('tooltip')).toBeVisible();
    });

    test(`the run page shows no count chip on the checks step as drawn on a ${size.name} in ${scheme}`, async ({
      page,
    }) => {
      await openSettled(page, '/runs/run-working/checks', size, scheme);
      await expect(page.getByRole('tab', { name: 'Status' })).toBeVisible();
      await expect(page.getByRole('tab', { name: /^Output/ }).locator('[data-count-chip]')).toHaveCount(0);
    });

    test(`the run page shows the count chip on the Output tab, equal to the All count, as drawn on a ${size.name} in ${scheme}`, async ({
      page,
    }) => {
      await openSettled(page, '/runs/run-working?tab=output', size, scheme);
      const chip = page.getByRole('tab', { name: /^Output/ }).locator('[data-count-chip]');
      await expect(chip).toBeVisible();
      const all = await page.getByRole('button', { name: /^All \d+$/ }).textContent();
      expect(await chip.textContent()).toBe(all?.replace(/^All\s*/, ''));
    });
  }
}

for (const size of SIZES) {
  test(`the run page draws a skipped check's name whole and its long reason cut beside or under it, never over it, on a ${size.name}`, async ({
    page,
  }) => {
    await openSettled(page, '/runs/run-working/checks', size, 'light');
    const item = page.getByRole('listitem').filter({ hasText: 'skipped · no change under' });
    const name = item.getByText('script tests', { exact: true });
    const reason = item.getByText(/^skipped · no change under/);
    await expect(reason).toBeVisible();
    await settledPage(page);
    const nameBox = await name.boundingBox();
    const reasonBox = await reason.boundingBox();
    expect(nameBox).not.toBeNull();
    expect(reasonBox).not.toBeNull();

    const apart = nameBox!.x + nameBox!.width <= reasonBox!.x + 1 || nameBox!.y + nameBox!.height <= reasonBox!.y + 1;
    expect(apart, 'The name and the reason do not overlap').toBe(true);
    expect(await name.evaluate((element) => element.scrollWidth <= element.clientWidth)).toBe(true);
    expect(await reason.evaluate((element) => element.scrollWidth > element.clientWidth)).toBe(true);
    expect(reasonBox!.x + reasonBox!.width).toBeLessThanOrEqual(size.width);
    if (size.name === 'desktop') {
      const centre = reasonBox!.y + reasonBox!.height / 2;
      expect(centre).toBeGreaterThanOrEqual(nameBox!.y);
      expect(centre).toBeLessThanOrEqual(nameBox!.y + nameBox!.height);
    } else {
      expect(reasonBox!.y).toBeGreaterThanOrEqual(nameBox!.y + nameBox!.height - 1);
    }

    await reason.focus();
    await settledPage(page);
    const tooltip = page.getByRole('tooltip');
    await expect(tooltip).toBeVisible();
    await expect(tooltip).toHaveText(/^skipped · no change under .*concurrent-run-change\.spec\.ts$/);
    const focused = await reason.boundingBox();
    const tipBox = await tooltip.boundingBox();
    expect(tipBox, 'The tooltip stands under the reason, over none of the lines above it').not.toBeNull();
    expect(focused).not.toBeNull();
    expect(tipBox!.y).toBeGreaterThanOrEqual(focused!.y + focused!.height - 1);
  });
}

for (const size of SIZES) {
  for (const scheme of SCHEMES) {
    test(`the checks step shows a skipped check on one line, saved as a look on a ${size.name} in ${scheme}`, async ({
      page,
    }, testInfo) => {
      await openSettled(page, '/runs/run-working/checks', size, scheme);
      const item = page.getByRole('listitem').filter({ hasText: 'skipped · no change under' });
      await expect(item.getByText('script tests', { exact: true })).toBeVisible();
      await settledPage(page);
      await saveLook(page, testInfo, { page: 'run', state: 'checks-step', scheme, ...size });
    });

    test(`the checks step shows a cut skip reason whole in a tooltip, saved as a look on a ${size.name} in ${scheme}`, async ({
      page,
    }, testInfo) => {
      await openSettled(page, '/runs/run-working/checks', size, scheme);
      await page.getByText(/^skipped · no change under/).focus();
      await expect(page.getByRole('tooltip')).toBeVisible();
      await settledPage(page);
      await saveLook(page, testInfo, { page: 'run', state: 'skip-reason-tooltip', scheme, ...size });
    });
  }
}

/** The Planner drawer over the run page, and the page behind it: the drawer's width and place, and whether the tab bar moved. */
async function expectDrawerKeepsPage(page: Page, size: (typeof SIZES)[number], before: Box): Promise<void> {
  const dialog = page.getByRole('dialog', { name: 'Planner' });
  // The drawer slides in on its paper, which holds no landmark that settledPage compares: its box is read once the
  // paper's own animations have finished.
  await dialog.evaluate((element) => {
    const paper = element.closest('.MuiDrawer-paper') ?? element;
    return Promise.all(paper.getAnimations().map((animation) => animation.finished));
  });
  const drawer = await dialog.boundingBox();
  expect(drawer).not.toBeNull();
  expect(drawer!.x + drawer!.width).toBeLessThanOrEqual(size.width + 1);
  expect(drawer!.y).toBeLessThanOrEqual(1);
  if (size.name === 'desktop') {
    expect(drawer!.width / size.width).toBeCloseTo(0.75, 1);
  } else {
    expect(drawer!.width).toBeCloseTo(size.width, -1);
  }
  await expect(page.locator('.MuiBackdrop-root')).toBeVisible();
  const after = await page.getByRole('tablist', { name: 'Step panel', includeHidden: true }).boundingBox();
  expect(after).not.toBeNull();
  const boxes = `tab bar before ${JSON.stringify(before)}, after ${JSON.stringify(after)}`;
  expect(Math.abs(after!.x - before!.x), boxes).toBeLessThanOrEqual(1);
  expect(Math.abs(after!.y - before!.y), boxes).toBeLessThanOrEqual(1);
  const overflow = await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth);
  expect(overflow).toBeLessThanOrEqual(0);
  await settledPage(page);
}

const STEP_READ = '**/swarmloop-api/runs/run-working/steps/**';
const FONT_FILE = '**/_next/static/media/*.woff2';
/**
 * The animation frames the page draws while its step read is held back, before the read and fonts go through: about half
 * a second at 60 Hz, long enough that reads the test takes straight after its busy check land before the held read does.
 */
const HELD_FRAMES = 30;

/** Resolves once the page has drawn `count` animation frames. The page counts them itself, so no timer is involved. */
function framesDrawn(page: Page, count: number): Promise<void> {
  return page.evaluate(
    (frames) =>
      new Promise<void>((resolve) => {
        let left = frames;
        const draw = (): void => {
          left -= 1;
          if (left === 0) resolve();
          else requestAnimationFrame(draw);
        };
        requestAnimationFrame(draw);
      }),
    count,
  );
}

/**
 * What keeps a click from taking, read in the page in one command: `disabled`, `moving` when the target's box changes over
 * two animation frames the page draws, `covered` when something else is what the page hits at the target's centre, and
 * `ready` otherwise. One command, because under load every command the test sends takes time from its limit.
 */
function pickState(target: Locator): Promise<string> {
  return target.evaluate(async (element) => {
    const nextFrame = (): Promise<void> => new Promise((resolve) => requestAnimationFrame(() => resolve()));
    const placed = (): string => JSON.stringify(element.getBoundingClientRect());
    if (element.matches(':disabled, [aria-disabled="true"]')) return 'disabled';
    element.scrollIntoView({ block: 'nearest', inline: 'nearest' });
    const before = placed();
    await nextFrame();
    await nextFrame();
    if (placed() !== before) return 'moving';
    const box = element.getBoundingClientRect();
    const hit = document.elementFromPoint(box.left + box.width / 2, box.top + box.height / 2);
    return hit !== null && element.contains(hit) ? 'ready' : 'covered';
  });
}

/**
 * Waits for the state a click needs, each under its own message, so a stall fails under that line and not on the test's
 * limit: the target is shown, and then it is ready (enabled, standing still over two drawn frames, covered by nothing).
 * A failed poll names the state the target stayed in.
 */
async function readyToPick(target: Locator, what: string): Promise<void> {
  await expect(target, `${what} is shown`).toBeVisible();
  await expect.poll(() => pickState(target), { message: `${what} is ready to be picked` }).toBe('ready');
}

/**
 * Opens the page with the run's step read and the page's font files held back. Returns once the page is busy with the
 * read in flight, and `loaded` resolves once `open` has finished. The step read is let through after the page has
 * drawn HELD_FRAMES frames, and the fonts after that. It does not wait for the page to settle: a test calls settledPage
 * itself, so a read it measures before its settledPage call is measured while the read is still held.
 */
async function openSlowly(page: Page, open: () => Promise<unknown>): Promise<{ loaded: Promise<unknown> }> {
  let arrive!: () => void;
  const arrived = new Promise<void>((resolve) => (arrive = resolve));
  let releaseFonts!: () => void;
  const fontsReleased = new Promise<void>((resolve) => (releaseFonts = resolve));
  const holdStep = async (route: Route): Promise<void> => {
    arrive();
    await framesDrawn(page, HELD_FRAMES);
    releaseFonts();
    await route.continue();
  };
  const holdFont = async (route: Route): Promise<void> => {
    await fontsReleased;
    await route.continue();
  };
  await page.route(STEP_READ, holdStep);
  await page.route(FONT_FILE, holdFont);
  const opened = open();
  await Promise.race([arrived, opened]);
  await expect(page.locator('body')).toHaveAttribute('aria-busy', 'true');
  const loaded = opened.finally(async () => {
    await page.unroute(STEP_READ, holdStep);
    await page.unroute(FONT_FILE, holdFont);
  });
  return { loaded };
}

for (const size of SIZES) {
  for (const scheme of SCHEMES) {
    test(`the Planner opens as a drawer over the run page on a ${size.name} in ${scheme}, and the page behind does not move`, async ({
      page,
    }) => {
      await page.emulateMedia({ colorScheme: scheme });
      await gotoAtSize(page, '/runs/run-working', { width: size.width, height: size.height });
      await settledPage(page);
      await expect(page.getByRole('tab', { name: 'Status', selected: true })).toBeVisible();
      const before = await page.getByRole('tablist', { name: 'Step panel', includeHidden: true }).boundingBox();

      await page.goto('/runs/run-working?planner=');
      await settledPage(page);
      await expect(page.getByText('Plan the checkout')).toBeVisible();
      await expectDrawerKeepsPage(page, size, before);
    });
  }

  test(`the Planner opens as a drawer over the run page on a ${size.name} when the step's read and the fonts come late, and the page behind does not move`, async ({
    page,
  }) => {
    const { loaded } = await openSlowly(page, () =>
      gotoAtSize(page, '/runs/run-working', { width: size.width, height: size.height }),
    );
    await settledPage(page);
    await expect(page.getByRole('tab', { name: 'Status', selected: true })).toBeVisible();
    const before = await page.getByRole('tablist', { name: 'Step panel', includeHidden: true }).boundingBox();
    await loaded;

    const planner = await openSlowly(page, () => page.goto('/runs/run-working?planner='));
    await settledPage(page);
    await expect(page.getByText('Plan the checkout')).toBeVisible();
    await planner.loaded;
    await expectDrawerKeepsPage(page, size, before);
  });
}

const TAB_STATES = ['Status', 'Output', 'Planner', 'Brief', 'Plan', 'Decisions', 'Subtasks'];

for (const size of SIZES) {
  for (const state of STATES.filter((candidate) => TAB_STATES.includes(candidate.name))) {
    test(`the ${state.name} tab starts 16 px under the tabs on a ${size.name}`, async ({ page }) => {
      await gotoAtSize(page, state.url, { width: size.width, height: size.height });
      await settledPage(page);
      await expect(state.ready(page)).toBeVisible();

      // The tab bar is the element right above the tab bodies; its box holds the line under the tabs, which the tablist's own box does not.
      const tabs = await page
        .locator('[role="tabpanel"]')
        .first()
        .locator('xpath=preceding-sibling::*[1]')
        .boundingBox();
      const first = await page.locator('[role="tabpanel"]:not([hidden]) > :first-child').boundingBox();
      expect(tabs).not.toBeNull();
      expect(first).not.toBeNull();
      expect(first!.y - (tabs!.y + tabs!.height)).toBeCloseTo(16, 0);
    });
  }
}

for (const size of SIZES) {
  for (const scheme of SCHEMES) {
    test(`the Planner tab of a step, saved as a look on a ${size.name} in ${scheme}`, async ({ page }, testInfo) => {
      await page.emulateMedia({ colorScheme: scheme });
      await gotoAtSize(page, '/runs/run-working/implement', { width: size.width, height: size.height });
      await settledPage(page);
      const planner = page.getByRole('tab', { name: /^Planner/ });
      await readyToPick(planner, 'The Planner tab');
      await planner.click();
      await expect(page.getByText('The plan is ready and implement is working on it.')).toBeVisible();
      await saveLook(page, testInfo, { page: 'run', state: 'planner-tab', scheme, ...size });
    });
  }
}

for (const size of SIZES) {
  test(`the run page draws the robot strip under its board and above the step panel, reading Sisyphusing, on a ${size.name}`, async ({
    page,
  }) => {
    await gotoAtSize(page, '/runs/run-working', { width: size.width, height: size.height });
    await settledPage(page);
    const strip = page.getByTestId('robot-strip');
    await expect(strip).toContainText('Sisyphusing');
    const board = await page.getByTestId('board-card').boundingBox();
    const box = await strip.boundingBox();
    const tabs = await page.getByRole('tablist', { name: 'Step panel' }).boundingBox();
    expect(board).not.toBeNull();
    expect(box).not.toBeNull();
    expect(tabs).not.toBeNull();
    expect(box!.y).toBeGreaterThanOrEqual(board!.y + board!.height);
    expect(tabs!.y).toBeGreaterThanOrEqual(box!.y + box!.height);
    await expectNothingCut(page, size);
  });
}

test('the run page keeps the robot strip words whole in a window of 900 px, beside the run column', async ({ page }) => {
  await gotoAtSize(page, '/runs/run-working', { width: 900, height: 900 });
  await settledPage(page);
  await expect(page.getByTestId('robot-strip')).toContainText('Sisyphusing');
  // A line that is wider than the card is cut by the card, so a line's text must end inside the card's edge.
  const cut = await page.getByTestId('robot-strip').evaluate((strip) => {
    const edge = strip.getBoundingClientRect().right;
    return [...strip.querySelectorAll('p')].some((line) => {
      const range = document.createRange();
      range.selectNodeContents(line);
      return range.getBoundingClientRect().right > edge;
    });
  });
  expect(cut).toBe(false);
  await expectNothingCut(page, { name: 'narrow desktop', width: 900, height: 900 });
});
