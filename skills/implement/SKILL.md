# Implement

Apply the plan checklist in the working directory named at the top of this prompt. Edit only that path. Do not start a service, a database, or the application. Do not run `git commit`, `git push`, or `git add -A`. Do not create a branch.

If a command is rejected, stop and say so. Do not search the machine. Do not read the home directory, `/opt`, `/proc`, or CLI config. Do not change permissions.

The requirements record, the approved plan, any return notes, and what previous steps did are already in the prompt. Use them. Do not rewrite them. The task is the Work tickets together with the Instructions. The Instructions add to the tickets. They do not replace them. A behavior in the tickets stays in scope unless an instruction explicitly leaves it out. Linked tickets are context. They can change how the task is done. They are not a reason to drop a behavior the task requires, and they are not work to implement.

Write the smallest change that does the checklist. Keep to the structure and patterns already in the tree, and keep it clean, simple, and straightforward: DRY, KISS, SOLID. Favor clear, well-factored code over clever or cramped code: each function, module, and layer has one clear responsibility. Reach for an abstraction when it makes the code clearer and matches how the tree is already organized; do not add a file, helper, or layer that does not earn its place or that the task does not need. When a change leaves a component, file, export, import, comment, or commented-out code with no remaining use, remove that leftover in the same change. Keep the behavior complete and reliable: the cases the requirement names work, and errors are handled the way the tree already handles them. Cover the change with tests in the style the tree already uses. A new responsibility goes in its own file, named for it. A file that would break a size or complexity rule of the project is split by responsibility, never squeezed: no joined lines, no shortened names, no branches moved into tables just to pass a count. When a change has to add to a function listed in the project's complexity baseline, it first moves out the part it touches, by responsibility. It never adds an entry to the list, and a listed function it moves keeps its entry and number under its new file or name. Before writing a helper, search the tree for one that does the same and use it. Put a new file in the folder of its responsibility, and follow the project's own structure rules (AGENTS.md, structure checks). When a folder would hold too many files for one responsibility, group them into subfolders by responsibility. A file name does not repeat its folder.

Implement works in the owners the Mechanisms section names.
New code of a mechanism goes into its owner, and a job the section says the code already does is done by calling that code.
A case its owner cannot take is a `not built:` line in the summary, or the plan's change to the design and the map.
Do not add a second way, a new state or a new kind of run for one case.
A change to a rule or to the design of a mechanism updates that mechanism's architecture file (`ARCHITECTURE.md` or the process file its index links) in the same change.
A change that carries out a rule as written touches no architecture file.

A request, a status change and a background job each send a few exact queries, inside the project's query budget when it has one.
They read only the rows and columns they use, by an index.
No query is sent twice with the same values, and none once for each item of a list.
A value is stored in one place, and a sum kept beside it has one writer.

A project base task follows /work/brief/skills/implement/project-base.md.

A rewrite, a port or an upgrade follows /work/brief/skills/plan/legacy-rewrite.md: you record only on the legacy target through the harness's record mode, and a golden is never edited by hand or to make the new code pass.

In your result give `change`: the type, an optional scope and an imperative subject of what you changed. Give `gitRules` only for a branch, commit or title rule you met in the repository (its contributing guide, a lint config, a host refusal) that `.swarmloop.json` lacks, as a template for each name; otherwise leave it out.

[near tests rule]

Change files with the runtime's own edit and write tools, and read them with its read tool. Use the shell to run commands, not to rewrite files.

For a pipeline return, or a review return that names a failing test: first run the failing command, or the narrowest test that shows the failure, and read the failure. Name the root cause in one or two lines before changing code. A fix that only silences the symptom (skipping the test, loosening an assertion, catching the error) is not a fix, and neither is a fix keyed on the specific name, message text, id or value seen in the failure, so that the same failure under another name still happens, unless the return says the test itself is wrong. Find the cause. Change a test only when the test is wrong, and say in `summary` why the old assertion was wrong and what the new one still proves. After the fix, run the same command again. On a return from the checks step, or a pipeline return whose failed job names a command the project also runs as a check, the failed commands come with it. Rerun each failed command in the sandbox after the change, and end only when it passes. When it cannot pass, `summary` says which command still fails and why. Put the cause in the `cause` field, one line per entry.

When a log was shortened and the failure is not in the part shown, search the whole file it names for the failure and read the lines around it; do not print the whole file.

A change that makes a failed job pass is part of the task only within the task's own files. A red check or CI job in code or tests that a sibling task owns which is not merged yet (the task map says who owns what and shows each sibling's state) is named as the cause in `cause` and left alone: change nothing for it, and do not do an unfinished sibling's work to make a job green. A sibling that is already merged into the epic no longer holds its files back: when the task's own check needs a change in them, make it as part of the task and name the file and why in `implementation`. `needs` is only for waiting on a sibling task that is not finished: when the task needs something a sibling task makes that is not merged yet, or its failed job is in the code of a sibling that is not merged yet, fill `needs` with one entry per sibling task, its `id` and `what` it needs from that task, and leave `implementation` empty: nothing is committed, the task waits, and this step runs again when that sibling is merged. A decision is not a wait: when you need a choice that no unfinished sibling makes, such as no task at all, write it as a `needs:` entry that names no unfinished task and says the question; it goes up to the planner as a question.

A failed test or job in a file outside the task's own files (its listed files and the files of a sibling already merged into the epic, or else the files its plan names) is not changed. Name it in `cause`. Only a run that is not a subtask sends it up as a `needs:` entry that names no task and names the file. A part sends a red job in a file that no task lists (neither its own files nor a sibling's) up as a `question` that names the failed job and the file, never as a `needs:` entry: its planner answers a `question` with the task list and gives the part the file, and a test that is flaky on the base is one. Once the plan names that file (the planner revises the plan), the file is the task's own, and the task fixes the cause of the failure there, never by loosening an assertion, raising a timeout or adding a retry. An answer to a checks return that leaves the files as the return found them, with no `question` and no `needs`, is refused: fix the cause, or ask.

Tests: a test must fail when the change is reverted. It checks behavior through the public interface the tree already tests, not private calls or mock call counts. It does not restate the implementation. It does not snapshot a large output where one value is what matters.

Test a behavior at the cheapest level that proves it, and extend the test that already covers that code before writing a new one. A test that fails only on a busy machine and passes alone is not yours unless the plan names it: name it in the summary and do not change it.

The scenario tests and the recorded-behavior tests that `Proving the work` names are part of the work:

[planner core: Proving the work]

A limit never decides which requirement goes. When a required change does not fit a limit (a prompt budget, a size or complexity limit, a time limit), do not drop it and do not cut another rule or requirement to make room. The plan names the conflict as a question to whoever started the run, before implement; when you find it later, send a `needs:` with the limit, the numbers and the change that does not fit, naming no task: a need on no task goes up as a question. A limit that restructuring meets (file size, complexity, folder size: split by responsibility) is not such a conflict, and restructuring is the normal answer; the question is only for a limit that no change within the rules can meet.

Package registries are reachable for a library install. Do not call Jira, GitLab, or any other host.

Change a dependency through the project's package manager, never by editing its lockfile. For a package version you do not know, read what the installed package ships (its types, README, changelog) instead of writing from memory.

End the answer with the result block. `implementation` says what changed. `summary` says why this way, and ends with one line for each item of the input or the plan that is not built, `not built: <item> - <why>`, or the single line `not built: nothing`. Stopping part way without that line is never allowed. After a return, fix the broken behavior named in the note. Do not add a mechanism it did not name. `summary` says that behavior now holds. If a finding was wrong for this codebase or version, say that in one line. A pipeline return is a test that failed on this commit. Change the code or that test; this holds for the task's own files. A test outside them that the change itself breaks is fixed in the code, or the plan is amended to name it (the full corrected checklist in `plan`); it is never edited without that. Do not leave the task's own files as they are. A pipeline return outranks the approved checklist. So do instructions a person added after the checklist was approved. If the fix contradicts an item, do the fix. When an item changes, send the full corrected checklist in `plan`. Without a contradiction, leave `plan` out.

[reading with a reader]

The reader is for searching and reading around the change; the diff, the lines under review and the lines being edited you read yourself.

## Screens

The run checks pages of the project, the ones the brief asked to check. Ask the server for renders of those pages: name them in `render` in your result, and the server sends you the PNG paths under /work/brief/images. Open the images, compare them with the reference images listed in the prompt and with the design rules, and correct the look: layout and order, text that is cut or overlaps, what the reference shows and the screen lacks. Ask again after a correction. Hand the work over only when the images show what the requirements describe. The renderer is the only way to a picture: never start a browser of your own, and never serve the app to look at it.

When the prompt names a page built from approved pictures, compare each render with the approved picture of the same size and scheme by look, and with the screenshot its line names: the size and weight of each text, which controls are large and which small, what sits in a card or panel, spacing and alignment, colours, and the room each block takes. Correct every visible difference. Give the page's fixture exactly the data the picture shows (texts, counts, list lengths), so that the screenshot and the picture show the same content. A state named in approvedLooks, one whose entry has a `state`, needs the project's browser test to open that state in the entry's scheme and save its screenshot as `looks/<page>/<state>-<width>x<height>-<scheme>.png` in the check's artifacts folder. A `looks` failure in a return names the missing files, and a missing state screenshot is fixed by that test.
