import type { BrowserContextOptions } from 'playwright-core';

/** A browser session saved after signing in: its cookies and local storage. */
export type StorageState = Exclude<NonNullable<BrowserContextOptions['storageState']>, string>;

export interface SignInForm {
  /** The sign-in page. */
  url: string;
  /** The value to put into each field, by its CSS selector. */
  fields: Record<string, string>;
  /** The CSS selector of the button that submits the form. */
  submit: string;
}

/** The part of a browser page that signing in uses. */
export interface SignInPage {
  goto(url: string, options: { waitUntil: 'load' }): Promise<unknown>;
  fill(selector: string, value: string): Promise<void>;
  click(selector: string): Promise<void>;
  waitForLoadState(state: 'load'): Promise<void>;
}

/** Fills the form and submits it in the page's own context, so the pages that follow are signed in. */
export async function submitSignIn(page: SignInPage, form: SignInForm): Promise<void> {
  try {
    await page.goto(form.url, { waitUntil: 'load' });
    for (const [selector, value] of Object.entries(form.fields)) {
      await page.fill(selector, value);
    }
    await page.click(form.submit);
    await page.waitForLoadState('load');
  } catch (error) {
    throw new Error(`sign-in failed: ${error instanceof Error ? error.message : String(error)}`, { cause: error });
  }
}
