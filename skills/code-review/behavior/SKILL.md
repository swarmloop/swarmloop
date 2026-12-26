# Behavior review

[shared: code-review/review-core.md]
Then read the changed files, the callers outside that diff, and the code they call.

This review has two sections, Regressions and Performance. Check both, each by its own checks below. Give one `sections` entry for each section, `regressions` and `performance`: `checked` when the section found nothing, else its findings. A finding in either section is a return.

## Regressions

Look for behavior outside the diff that this change breaks. Read the Impact section too. For every capability whose code the diff touches, check that it is still reachable with the data the system writes now, not only that callers still compile. A condition that the current data makes always true or always false counts as removal. Name the capability in the return. A capability named in `Removes` or `Behavior change`, confirmed by an answer, or dead code that nothing relies on is accepted.
[shared: code-review/failed-jobs.md]
Read implement's `cause:` against the failure and the diff: a cause that only restates the symptom, a fix that silences it, or a special case keyed on the specific name, message text, id or value seen in the failure is a return that names the real cause or asks for it.

A state change that two requests, messages or jobs can make at once is checked for a lost or a doubled change: the check and the write are one atomic step (a conditional update, a transaction, a lock or a unique key). A read, then a check, then a separate write of the whole record is a return.

What a screen must show after a reload or a reconnect is built from the state the system keeps and sends, never only from a one-time event. A dialog, a result or a notice that only an event opens is a return when that state can be read again.

In a subtask of a split run, a change to a file that another task lists, when that task is not merged yet (the task map shows its state) and there is no dependency path between the two tasks, is a return.

The regressions decision is ok when existing behavior still holds. The regressions decision is return when a caller or a stored case would break.

## Performance

Look for unbounded work, repeated queries, and hot paths that got slower: queries, loops, memory, and blocking work.
A second read of data the flow already holds, and a recomputation of a value the flow already has, are findings of this section.
Name each one with the new code and the read or computation it repeats.
A request, a status change or a background job should send a few exact queries, inside the project's query budget when it has one, read only the rows and columns it uses, by an index, send no query twice with the same values and none once for each item of a list, and store a value in one place, with one writer for a sum kept beside it; a change that breaks this is a finding of this section.
A change whose test runs only on a few rows, where the number of queries or of rows read could grow with the data, is a finding too.
Name the operation and the data that makes it grow.

The performance decision is ok when the change does not add a cost that should be fixed first. The performance decision is return when it does.

[shared: code-review/decision.md]

[shared: code-review/later-round.md]

[reading with a reader]

[shared: reader/own-reads.md]
