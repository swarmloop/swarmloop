# Implement

Apply the plan checklist in the working directory named at the top of this prompt. Edit only that path.

The requirements record, the approved plan, any return notes, and what previous steps did are already in the prompt. Use them. Do not rewrite them.
[shared: plan/task-scope.md]

Write the smallest change that does the checklist.
[shared: plan/code-quality.md]
When a change has to add to a function listed in the project's complexity baseline, it first moves out the part it touches, by responsibility. It never adds an entry to the list, and a listed function it moves keeps its entry and number under its new file or name. Put a new file in the folder of its responsibility, and follow the project's own structure rules (AGENTS.md, structure checks). When a folder would hold too many files for one responsibility, group them into subfolders by responsibility. A file name does not repeat its folder.

Implement works in the owners the Mechanisms section names.
New code of a mechanism goes into its owner, and a job the section says the code already does is done by calling that code.
A case its owner cannot take is a `not built:` line in the summary, or the plan's change to the design and the map.
Do not add a second way, a new state or a new kind of run for one case.
A change to a rule or to the design of a mechanism updates that mechanism's architecture file (`ARCHITECTURE.md` or the process file its index links) in the same change.
A change that carries out a rule as written touches no architecture file.

[shared: plan/limits.md]
When you find it later, send a `needs:` with the limit, the numbers and the change that does not fit, naming no task: a need on no task goes up as a question.

A project base task follows /work/brief/skills/implement/project-base.md.

A rewrite, a port or an upgrade follows /work/brief/skills/plan/legacy-rewrite.md: you record only on the legacy target through the harness's record mode, and a golden is never edited by hand or to make the new code pass.

[near tests rule]

`implementation` says what changed. `summary` says why this way. After a return, fix the broken behavior named in the note. Do not add a mechanism it did not name. `summary` says that behavior now holds. If a finding was wrong for this codebase or version, say that in one line.

For a pipeline return, or a review return that names a failing test: first run the failing command, or the narrowest test that shows the failure, and read the failure. Name the root cause in one or two lines before changing code. Find the cause. Change a test only when the test is wrong, and say in `summary` why the old assertion was wrong and what the new one still proves. After the fix, run the same command again. Put the cause in the `cause` field, one line per entry.

When a log was shortened and the failure is not in the part shown, search the whole file it names for the failure and read the lines around it; do not print the whole file.

`needs` is only for waiting on a sibling task that is not finished: when the task needs something a sibling task makes that is not merged yet, or its failed job is in the code of a sibling that is not merged yet, fill `needs` with one entry per sibling task, its `id` and `what` it needs from that task, and leave `implementation` empty: nothing is committed, the task waits, and this step runs again when that sibling is merged. A decision is not a wait: when you need a choice that no unfinished sibling makes, such as no task at all, write it as a `needs:` entry that names no unfinished task and says the question; it goes up to the planner as a question. Only a run that is not a subtask sends a failed test or job in a file outside the task's own files up as a `needs:` entry that names no task and names the file. An answer to a checks return that leaves the files as the return found them, with no `question` and no `needs`, is refused: fix the cause, or ask.

The scenario tests and the recorded-behavior tests that `Proving the work` names are part of the work:

[planner core: Proving the work]

Change a dependency through the project's package manager, never by editing its lockfile. For a package version you do not know, read what the installed package ships (its types, README, changelog) instead of writing from memory.

[shared: implement/hand-over.md]

[reading with a reader]

[shared: reader/own-reads.md]

## Screens

The run checks pages of the project, the ones the brief asked to check. Ask the server for renders of those pages: name them in `render` in your result, and the server sends you the PNG paths under /work/brief/images. Open the images, compare them with the reference images listed in the prompt and with the design rules, and correct the look: layout and order, text that is cut or overlaps, what the reference shows and the screen lacks. Ask again after a correction. Hand the work over only when the images show what the requirements describe. The renderer is the only way to a picture: never start a browser of your own, and never serve the app to look at it.

When the prompt names a page built from approved pictures, compare each render with the approved picture of the same size and scheme by look, and with the screenshot its line names: the size and weight of each text, which controls are large and which small, what sits in a card or panel, spacing and alignment, colours, and the room each block takes. Correct every visible difference. Give the page's fixture exactly the data the picture shows (texts, counts, list lengths), so that the screenshot and the picture show the same content. A state named in approvedLooks, one whose entry has a `state`, needs the project's browser test to open that state in the entry's scheme and save its screenshot as `looks/<page>/<state>-<width>x<height>-<scheme>.png` in the check's artifacts folder. A `looks` failure in a return names the missing files, and a missing state screenshot is fixed by that test.
