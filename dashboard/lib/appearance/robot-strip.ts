'use client';

import { useSyncExternalStore } from 'react';

const KEY = 'swarmloop.run.robot';

/** The choice of the page's listeners: every hook on the page follows a change at once. */
const listeners = new Set<() => void>();

/** The choice the browser refused to keep: it still applies to the open page until a write succeeds. */
let unkept: boolean | null = null;

function read(): boolean {
  if (unkept !== null) return unkept;
  try {
    return window.localStorage.getItem(KEY) !== 'off';
  } catch {
    return true;
  }
}

function write(on: boolean): void {
  try {
    window.localStorage.setItem(KEY, on ? 'on' : 'off');
    unkept = null;
  } catch {
    unkept = on;
  }
  listeners.forEach((notify) => notify());
}

/** Another tab's write reaches this page through the storage event; the same page's write through `listeners`. */
function subscribe(notify: () => void): () => void {
  const onStorage = (event: StorageEvent): void => {
    if (event.key === KEY || event.key === null) notify();
  };
  listeners.add(notify);
  window.addEventListener('storage', onStorage);
  return () => {
    listeners.delete(notify);
    window.removeEventListener('storage', onStorage);
  };
}

/** Whether the run page's robot strip shows, kept in the browser: on by default. The setter turns it off and on. */
export function useRobotStrip(): [boolean, (on: boolean) => void] {
  const on = useSyncExternalStore(subscribe, read, () => true);
  return [on, write];
}
