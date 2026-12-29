import '@testing-library/jest-dom/vitest';
import { cleanup } from '@testing-library/react';
import { afterEach, vi } from 'vitest';
import { resetEmotionCache } from './test/environment/emotion-cache';
import { resetNavigation } from './test/environment/fake-navigation';
import { resetFakeSocket } from './test/environment/fake-socket';
import { appStarted } from './lib/reads-busy';

// The app has started in every test: the busy mark of its start hold would otherwise stay on in jsdom.
appStarted();

// Unmount first, so nothing a test rendered runs against a reset mock.
afterEach(() => {
  cleanup();
  resetEmotionCache();
  vi.resetAllMocks();
  resetFakeSocket();
  resetNavigation();
  window.sessionStorage.clear();
});

vi.mock('next/navigation', () => import('./test/environment/fake-navigation'));

// jsdom has no matchMedia, and MUI's color-scheme code reads it.
Object.defineProperty(window, 'matchMedia', {
  writable: true,
  value: (query: string) => ({
    matches: false,
    media: query,
    onchange: null,
    addListener: vi.fn(),
    removeListener: vi.fn(),
    addEventListener: vi.fn(),
    removeEventListener: vi.fn(),
    dispatchEvent: vi.fn(),
  }),
});
