'use client';

import { useKeptChoice } from './kept-choice';

const KEY = 'swarmloop.run.robot';

/** Whether the run page's robot strip shows, kept in the browser: on by default. The setter turns it off and on. */
export function useRobotStrip(): [boolean, (on: boolean) => void] {
  const [value, setValue] = useKeptChoice(KEY);
  return [value !== 'off', (on) => setValue(on ? 'on' : 'off')];
}
