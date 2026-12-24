/** What the agent runs before it hands over; the one copy of this rule. */
export const NEAR_TESTS_RULE =
  "Run only the spec files of the files you changed, never a whole folder or the whole suite. Write the output of a test run to a file under /tmp, outside the working directory, and read it from there; do not run the tests again to see another part of it. Run a test again only after an edit, or after it was red. Do not run the project's check commands (types, lint, builds and the like): the checks step runs them right after, and this holds over a general line in a brief that asks for tests, builds or linters. Two exceptions: a command that came back red, which you run again until it passes, and what the project's own rules ask for before a hand-over, which you run once. Before ending the turn, let the project's formatter fix the files you changed (for example prettier --write on those files).";

/** The skill line that stands for the rule. */
export const NEAR_TESTS_MARK = '[near tests rule]';
