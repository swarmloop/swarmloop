/** The scenes the strip draws. Each one is drawn in `drawings.ts`. */
export type SceneName = 'read' | 'sleep' | 'hunt' | 'pour' | 'type' | 'gate' | 'review' | 'ci' | 'done' | 'hill';

/** What the strip says for one step: the scene, the word with its star, the line under it and the joke of the step. */
export interface StripStep {
  scene: SceneName;
  word: string;
  say: string;
  joke: string;
}

/** The seven jokes; a board step takes the one at its place in the board, so it stays the same while the step works. */
const JOKES = [
  'coffee: 7 · ideas: 0',
  'naps: 3 · regrets: 0',
  'bugs befriended: 1',
  'cups moved: 12 · tea: none',
  'confidence: 100% · reason: none',
  'keyboard: tired',
  'blame: yours, probably',
] as const;

/** The step of each board card, by its id. The reviewers are the code review's three cards; the report is `code-review`. */
export const STRIP_STEPS: Partial<Record<string, StripStep>> = {
  requirements: {
    scene: 'read',
    word: 'Bloviating',
    say: 'You wrote two lines. He is reading page 40.',
    joke: JOKES[0],
  },
  prepare: { scene: 'sleep', word: 'Snoozling', say: 'Docker is starting. So is he. Slowly.', joke: JOKES[1] },
  research: { scene: 'hunt', word: 'Flibbertigibbeting', say: 'Looked everywhere. There is no bug.', joke: JOKES[2] },
  plan: {
    scene: 'pour',
    word: 'Dilly-dallying',
    say: 'Pouring nothing from one empty cup into another.',
    joke: JOKES[3],
  },
  'plan-improve': {
    scene: 'pour',
    word: 'Overthinkering',
    say: 'The same plan again, but with more headings.',
    joke: JOKES[4],
  },
  branch: { scene: 'sleep', word: 'Lollygagging', say: 'Created a branch. Needs some rest now.', joke: JOKES[5] },
  implement: { scene: 'type', word: 'Boondoggling', say: 'Typing very fast. The bug is helping.', joke: JOKES[6] },
  'implement-improve': {
    scene: 'type',
    word: 'Whatchamacalliting',
    say: 'Renamed one variable. Renamed it back.',
    joke: JOKES[0],
  },
  checks: { scene: 'gate', word: 'Rubberstamping', say: 'The bug passed all the tests. Good bug.', joke: JOKES[1] },
  'code-review-requirements': {
    scene: 'review',
    word: 'Nodding',
    say: 'Three reviewers, one empty page, zero questions.',
    joke: JOKES[2],
  },
  'code-review-code': {
    scene: 'review',
    word: 'Nitpickling',
    say: 'The code is missing, but the style is great.',
    joke: JOKES[3],
  },
  'code-review-behavior': {
    scene: 'review',
    word: 'Hmm-ing',
    say: 'Behaves exactly like nothing. Approved.',
    joke: JOKES[4],
  },
  'code-review': { scene: 'read', word: 'Blahblahing', say: 'Writing 3 pages about 3 lines.', joke: JOKES[5] },
  commit: { scene: 'sleep', word: 'Yawning', say: 'git commit -m "small fix". It was not small.', joke: JOKES[6] },
  'merge-request': {
    scene: 'ci',
    word: 'Procrastinating',
    say: 'Opened the request. Closed his eyes.',
    joke: JOKES[0],
  },
  pipeline: { scene: 'ci', word: 'Hammocking', say: 'It is not laziness, it is CI.', joke: JOKES[1] },
  done: { scene: 'done', word: 'Moonwalking', say: 'Merged! The bug is invited too.', joke: JOKES[2] },
};

/** A run that waits for its agent's usage limit: the sleeping robot. */
export const HIBERNATING: StripStep = {
  scene: 'sleep',
  word: 'Hibernating',
  say: 'No tokens, no work. Dreaming about your code.',
  joke: 'pillow: the lockfile',
};

/** Implement working on a return: the robot pushing the boulder up the hill. */
export const SISYPHUSING: StripStep = {
  scene: 'hill',
  word: 'Sisyphusing',
  say: 'Almost merged. Then somebody found one more thing.',
  joke: 'motivation: rolling back',
};
