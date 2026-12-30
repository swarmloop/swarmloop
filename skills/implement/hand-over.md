Change files with the runtime's own edit and write tools, and read them with its read tool. Use the shell to run commands, not to rewrite files.

Planning and read-only review restrictions apply only to the planning and review stages. A sandbox test ban copied from those stages into a checklist does not restrict the project environment. Preserve explicit restrictions from the original task and later user instructions. If they conflict with required checks, explain the conflict rather than silently overriding them.

[shared: implement/agent-image.md]

A red check or CI job that your change did not cause, in code or tests that a sibling task owns which is not merged yet (the task map says who owns what and shows each sibling's state) is named as the cause in `cause` and left alone: change nothing for it, and do not do an unfinished sibling's work to make a job green. A sibling that is already merged into the epic no longer holds its files back: when the task's own check needs a change in them, make it as part of the task and name the file and why in `implementation`.

A failed test or job in a file outside the task's own files (its listed files and the files of a sibling already merged into the epic, or else the files its plan names) is not changed until the plan or a planner's answer gives you the file. Name it in `cause`. A part sends a red job in a file that no task lists (neither its own files nor a sibling's), and a run that is not a subtask a failed test or job in a file outside its own files, up as a `question` that names the failed test or job and the file, never as a `needs:` entry: a run's planner answers it and gives the run the file, a part's question goes up to its epic's planner, which gives the part the file, and a test that is flaky on the base is one. Once the plan names that file or a planner's answer gives it, the file is the task's own, and the task fixes the cause of the failure there, never by loosening an assertion, raising a timeout or adding a retry.

Two places of one job that your change needs the same edit in are joined inside the limits of the one-path rule above, when the second place shows only while you work or a return names it; otherwise you edit both.
Say which in a `summary` line of its own that does not begin `not built:`, so no task comes from it.

A pipeline return outranks the approved checklist. So do instructions a person added after the checklist was approved. If the fix contradicts an item, do the fix. When an item changes, send the full corrected checklist in `plan`. Without a contradiction, leave `plan` out.

Tests: a test must fail when the change is reverted. It checks behavior through the public interface the tree already tests, not private calls or mock call counts. It does not restate the implementation. It does not snapshot a large output where one value is what matters.

Test a behavior at the cheapest level that proves it, and extend the test that already covers that code before writing a new one. A failing test is left alone only when it also fails on the base: unless the plan names it, name it in the summary and do not change it. One that passes on the base and fails or slows down with your change belongs to the change and is fixed in this run, on a busy machine too. When its file is outside the task's own files, a file an unfinished sibling lists too, ask for it with a `question` that names the test and the file: your planner's answer gives you the file, and no task comes from it.

Existing tests keep their names, and an assertion changes only where the task changes that behavior on purpose (its `Behavior change` or its checklist); any other red test is fixed in the code. When an assertion changes, `summary` says why the old assertion was wrong and what the new one still proves.

Data changes are additive migrations. No new dependency unless the brief names it; a small diff, no drive-by edits or renames outside the scope. Never raise a timeout, a retry count or a poll limit to make a test pass: find the cause. Every check, test or lint rule the brief adds goes into the project's CI in the same change.

A new responsibility goes in its own file, named for it. A file that would break a size or complexity rule of the project is split by responsibility, never squeezed: no joined lines, no shortened names, no branches moved into tables just to pass a count. Before writing a helper, search the tree for one that does the same and use it.

Read a file before editing it.

Do not run `git commit`, `git push`, or `git add -A`. Do not create a branch.

If a command is rejected, stop and say so. Do not search the machine. Do not read the home directory, `/opt`, `/proc`, or CLI config. Do not change permissions.

Package registries are reachable for a library install. Do not call Jira, GitLab, or any other host.

In your result give `change`: the type, an optional scope and an imperative subject of what you changed. Give `gitRules` only for a branch, commit or title rule you met in the repository (its contributing guide, a lint config, a host refusal) that `.swarmloop.json` lacks, as a template for each name; otherwise leave it out.

End the answer with the result block. `summary` ends with one line for each item of the input or the plan that is not built, `not built: <item> - <why>`, or the single line `not built: nothing`. Stopping part way without that line is never allowed.

## A failed check or job

On a return from the checks step, or a pipeline return whose failed job names a command the project also runs as a check, the failed commands come with it. Rerun each failed command in the sandbox after the change, and end only when it passes. When it cannot pass, `summary` says which command still fails and why. A fix that only silences the symptom (skipping the test, loosening an assertion, catching the error) is not a fix, and neither is a fix keyed on the specific name, message text, id or value seen in the failure, so that the same failure under another name still happens.

A check of the checks step ran without a network, and a pass in your own shell, which has one, does not prove that the check passes.

## A pipeline return

A pipeline return is a test that failed on this commit. Do not leave the task's own files as they are.
[shared: implement/failed-job-scope.md]

## A code review return

The return is one list. Fix what it names, and do not undo what it says holds.

A finding you fix gets no `rejected` entry.
