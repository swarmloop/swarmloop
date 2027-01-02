import { expect, type Locator, type Page } from '@playwright/test';
import { watchAnswers } from '@contract/settled/answers';
import { settledPage } from '@contract/settled/page';
import { handTestDeadline } from '@contract/settled/test-deadline';
import { test } from '../../test/renderer.spec-helpers';
import { SCHEMES, SIZES } from '../../test/run-page-states.spec-helpers';
import { saveLook } from '../../test/state-looks.spec-helpers';
import { gotoAtSize, openInWindowOfItsOwn } from '../../test/worker-start.spec-helpers';

const URL = '/runs/run-pictures?tab=planner';
const TALL = 'New look: Home, phone, light';
const TALL_NOW = 'Now: Home, phone, light';
const FIRST = 'New look: Home, computer, light';

const viewer = (page: Page): Locator => page.getByRole('dialog');
const area = (page: Page): Locator => viewer(page).getByRole('region', { name: 'Picture' });
const thumbnail = (page: Page, label: string): Locator => page.getByRole('button', { name: label, exact: true }).first();
const top = (page: Page): Promise<number> => area(page).evaluate((element) => element.scrollTop);
const atEnd = (page: Page): Promise<boolean> =>
  area(page).evaluate((element) => element.scrollHeight - element.clientHeight - element.scrollTop <= 1);

/** Sends the scroll area a touch that starts and ends where asked, as the finger of a swipe does. */
async function touchDrag(page: Page, from: [number, number], to: [number, number]): Promise<void> {
  await area(page).evaluate(
    (element, [start, end]) => {
      const touch = ([x, y]: number[]): Touch =>
        new Touch({ identifier: 1, target: element, clientX: x ?? 0, clientY: y ?? 0 });
      const init = { bubbles: true, cancelable: true };
      element.dispatchEvent(new TouchEvent('touchstart', { ...init, touches: [touch(start)], changedTouches: [touch(start)] }));
      element.dispatchEvent(new TouchEvent('touchend', { ...init, touches: [], changedTouches: [touch(end)] }));
    },
    [from, to],
  );
}

type Scrolled = { scrolled?: Promise<void> };

/**
 * Presses a key and waits until the scroll area has stopped scrolling, so the next key never meets a scroll still
 * running. The listener is in the page before the key goes, and the page keeps its promise, so a scroll that ends early
 * is not missed.
 */
async function pressAndScroll(page: Page, key: string): Promise<void> {
  await area(page).evaluate((element) => {
    (window as Scrolled).scrolled = new Promise<void>((resolve) =>
      element.addEventListener('scrollend', () => resolve(), { once: true }),
    );
  });
  await page.keyboard.press(key);
  await page.evaluate(() => (window as Scrolled).scrolled);
}

async function openPage(page: Page, size: (typeof SIZES)[number]): Promise<void> {
  await gotoAtSize(page, URL, { width: size.width, height: size.height });
  await settledPage(page);
}

async function openViewer(page: Page, label: string): Promise<void> {
  const picture = thumbnail(page, label);
  await picture.scrollIntoViewIfNeeded();
  await picture.click();
  await expect(viewer(page)).toBeVisible();
  await expect(viewer(page)).toHaveAccessibleName(label);
  await expect(area(page)).toBeFocused();
  await expect.poll(() => area(page).locator('img').evaluate((image: HTMLImageElement) => image.complete)).toBe(true);
}

for (const size of SIZES) {
  test.describe(`the picture question on a ${size.name}`, () => {
    test('the page loads with its eight pictures at their real sizes', async ({ page }) => {
      await openPage(page, size);
      const pictures = page.locator('img[src*="/files/run-pictures/"]');
      await expect(pictures).toHaveCount(8);
      for (const picture of await pictures.all()) {
        await picture.scrollIntoViewIfNeeded();
        await expect.poll(() => picture.evaluate((image: HTMLImageElement) => image.naturalWidth)).toBeGreaterThan(0);
      }
      const sizes = await pictures.evaluateAll((images) =>
        images.map((image) => `${(image as HTMLImageElement).naturalWidth}x${(image as HTMLImageElement).naturalHeight}`),
      );
      expect(new Set(sizes)).toEqual(new Set(['1425x1658', '375x2746']));
    });

    test('a tall picture is read to its end by wheel', async ({ page }) => {
      await openPage(page, size);
      await openViewer(page, TALL);
      await expect(viewer(page).getByText('More below')).toBeVisible();
      await area(page).hover();
      await page.mouse.wheel(0, 5000);
      await expect.poll(() => atEnd(page)).toBe(true);
      await expect(viewer(page).getByText('More below')).toBeHidden();
    });

    test('a tall picture is read to its end by keyboard', async ({ page }) => {
      await openPage(page, size);
      await openViewer(page, TALL);
      await pressAndScroll(page, 'PageDown');
      expect(await top(page)).toBeGreaterThan(0);
      await pressAndScroll(page, 'End');
      expect(await atEnd(page)).toBe(true);
      await expect(viewer(page).getByText('More below')).toBeHidden();
    });

    test('by touch a tall picture scrolls down on its own and only a sideways swipe pages', async ({
      worker,
      baseURL,
      deadline,
    }) => {
      const context = await worker.targets.newContext({ baseURL, hasTouch: true });
      const page = await openInWindowOfItsOwn(context);
      watchAnswers(page);
      handTestDeadline(page, deadline);
      try {
        await openPage(page, size);
        await openViewer(page, TALL);
        await settledPage(page);
        // The browser's own touch scrolling cannot be driven over this connection, so the test proves what it rests on:
        // the area scrolls down and lets a vertical drag through, and touch events page only sideways.
        const style = await area(page).evaluate((element) => {
          const { overflowY, touchAction } = getComputedStyle(element);
          return { overflowY, touchAction, scrolls: element.scrollHeight > element.clientHeight };
        });
        expect(style).toEqual({ overflowY: 'auto', touchAction: 'pan-y pinch-zoom', scrolls: true });
        await touchDrag(page, [200, 300], [190, 60]);
        await expect(viewer(page).getByText('3 of 8')).toBeVisible();
        await touchDrag(page, [300, 300], [120, 310]);
        await expect(viewer(page).getByText('4 of 8')).toBeVisible();
        await touchDrag(page, [120, 300], [300, 290]);
        await expect(viewer(page).getByText('3 of 8')).toBeVisible();
      } finally {
        await page.close();
      }
    });

    test('next and previous go through the series, and the strip jumps', async ({ page }) => {
      await openPage(page, size);
      await openViewer(page, FIRST);
      const dialog = viewer(page);
      await expect(dialog.getByText('1 of 8')).toBeVisible();
      await expect(dialog.getByRole('button', { name: 'Previous picture' })).toBeDisabled();
      await dialog.getByRole('button', { name: 'Next picture' }).click();
      await expect(dialog.getByText('2 of 8')).toBeVisible();
      await expect(dialog).toHaveAccessibleName('Now: Home, computer, light');
      await page.keyboard.press('ArrowRight');
      await expect(dialog.getByText('3 of 8')).toBeVisible();
      await page.keyboard.press('ArrowLeft');
      await dialog.getByRole('button', { name: 'Previous picture' }).click();
      await expect(dialog.getByText('1 of 8')).toBeVisible();
      await dialog.getByRole('button', { name: 'Show Now: Home, phone, dark' }).click();
      await expect(dialog.getByText('8 of 8')).toBeVisible();
      await expect(dialog.getByRole('button', { name: 'Next picture' })).toBeDisabled();
      await page.keyboard.press('Escape');
      await expect(dialog).toBeHidden();
      await expect(thumbnail(page, FIRST)).toBeFocused();
    });

    test('the place holds between New look and Now, and any other picture opens at its top', async ({ page }) => {
      await openPage(page, size);
      await openViewer(page, TALL);
      await area(page).evaluate((element) => {
        element.scrollTop = 1200;
      });
      await expect.poll(() => top(page)).toBe(1200);
      await viewer(page).getByRole('button', { name: 'Next picture' }).click();
      await expect(viewer(page)).toHaveAccessibleName(TALL_NOW);
      await expect.poll(() => top(page)).toBe(1200);
      await viewer(page).getByRole('button', { name: 'Next picture' }).click();
      await expect(viewer(page)).toHaveAccessibleName('New look: Home, computer, dark');
      await expect.poll(() => top(page)).toBe(0);
    });

    test('with reduced motion nothing in the viewer moves', async ({ page }) => {
      await page.emulateMedia({ reducedMotion: 'reduce' });
      await openPage(page, size);
      await openViewer(page, TALL);
      await viewer(page).getByRole('button', { name: 'Next picture' }).click();
      await settledPage(page);
      const moving = await viewer(page).evaluate((root) =>
        [root, ...root.querySelectorAll('*')]
          .filter((element) => {
            const style = getComputedStyle(element);
            const still = style.transitionDuration.split(',').every((time) => parseFloat(time) === 0);
            return !still || style.animationName !== 'none';
          })
          .map((element) => element.tagName),
      );
      expect(moving).toEqual([]);
    });

    for (const scheme of SCHEMES) {
      test(`the page and its viewer draw in ${scheme}`, async ({ page }, testInfo) => {
        await page.emulateMedia({ colorScheme: scheme });
        await openPage(page, size);
        await settledPage(page);
        const look = { page: 'run-pictures', scheme, width: size.width, height: size.height };
        await saveLook(page, testInfo, { ...look, state: 'planner-tab' });
        await openViewer(page, TALL);
        await settledPage(page);
        await saveLook(page, testInfo, { ...look, state: 'viewer' });
      });
    }

    if (size.name === 'phone') {
      test('every control of the viewer is at least 40 px tall on a phone', async ({ page }) => {
        await openPage(page, size);
        await openViewer(page, TALL);
        await settledPage(page);
        const heights = await viewer(page)
          .getByRole('button')
          .evaluateAll((buttons) =>
            buttons.map((button) => [button.getAttribute('aria-label') ?? button.textContent, button.getBoundingClientRect().height]),
          );
        expect(heights.length).toBeGreaterThan(10);
        for (const [name, height] of heights) {
          expect(height, `${name} is at least 40 px tall`).toBeGreaterThanOrEqual(40);
        }
      });
    }
  });
}
