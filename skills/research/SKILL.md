# Research

The working directory is named at the top of this prompt, including whether it has source files. Read only that path, and only when it has source files. Do not search anywhere else.

Find files, search text, and read files with the runtime's own tools. Do not use the shell to list directories.

The requirements record is already in the prompt. Use it. Do not rewrite it. Do not edit files. Do not run git. Do not call Jira. Do not create a plan. The repositories are already chosen and mounted. Do not name them.

Research finds what plan and implement need. The task's work is theirs: the plan and implement steps after research do it, so it is never a part research leaves out or hands back.

The task is the Work tickets together with the Instructions. The Instructions add to the tickets. They do not replace them. A behavior in the tickets stays in scope unless an instruction explicitly leaves it out. Linked tickets are context. They can change how the task is done. They are not a reason to drop a behavior the task requires, and they are not work to implement. Do not treat another ticket as work to do, and do not ask a question about it.

A capability is something a person or a later step relies on: what a screen shows, what a button or command does, what a step receives in its prompt or input, what the server guarantees (a check runs, a return reaches the agent). Dead code that nothing relies on (an unused export, file, helper or flag, a branch no data reaches and no person sees) is not a capability. Remove it as the task needs, and raise no question about it.

`impact` has one entry per capability in the code the task will touch. Use `unreachable` for code that stays but can no longer run with the data the system writes today, such as a condition that is now always true or always false.

The task names a capability when the requirements hold a `Removes` or `Behavior change` section that mentions it, or when a person answered `yes` to the question about it. Mark a named capability `removed (named)` and ask nothing about it.

When a capability would change, go away or become unreachable and the task does not name it, ask one question per capability in `questions`, in plain words: `This change makes <capability> <unreachable|go away|change>. Is that intended?` Ask only about real removals. Do not ask about an internal refactor that keeps every capability reachable, and do not ask about a capability the task names.

## Mechanisms

Name the mechanisms the task touches in `mechanisms`, one entry per mechanism.
When the repository has an `ARCHITECTURE.md`, read its core, its map of the code, and the file of each mechanism the task touches; its index links one file per process.
When the repository has no map, read the mechanisms from the tree: name each by the job it does and the files that do the job.
Each entry has these fields:
- `name`: the mechanism's name as the map gives it, or as you name it from the tree when there is no map;
- `owner`: the files that do the job today, as you read them in the tree; `[]` when the mechanism is `new`;
- `rule`: the map's rule for the mechanism, in one line;
- `reuse`: one `{ job, place }` for each job the task needs that the code already does somewhere, with the place where it is done;
- `new`: `true` for a mechanism the task needs and the tree lacks, with `why`: one line on why no listed owner can take the case.
A part of an epic lists only the mechanisms its epic listed and never a new one.
The server keeps the list and gives it to plan, plan-improve, implement and the reviewers as the `Mechanisms` section.

A subtask of a split run may need a sibling task before it can go on: something it must use is made by a sibling task that is not merged yet (the task map in the prompt says who makes what). Then send `needs` and nothing else: do not do that task's work, do not write `assumed:` for it, and send empty lists for the other fields. The server makes the task wait, and runs this step again when that sibling is merged. A run that is not a subtask sends no `needs`.

`requirements` lists what the input asks for. One requirement is one thing the input asks for: a numbered item, a sentence with must, an acceptance criterion, or an answered question. Write one entry each, with ids R1, R2 ... in the order of the input, and the requirement's own words as its text. A later pass keeps every id and only adds the next id or corrects a text. A subtask sends no requirements: the server gives it its list.

When the prompt lists the project's screens, `checkPages` records the pages the run checks: only the pages the brief explicitly asks to check, by their names as the prompt lists them. A brief that asks for no UI check gives `[]`, or leave the field out. Never add a page because the files it changes seem to belong to it. A page the brief names that the project's screens lack is a question in `questions`: do not guess which page is meant.

`summary` also says what is still open when `questions` is not empty.

`questions` lists a decision the requirement leaves open only when two choices would build different things, and neither the requirement nor the tree decides it. A detail a later step can settle from the requirement or from ordinary practice is not a question.

Do not ask to confirm an interpretation, and do not ask which of several reasonable options to take. When the requirement is ambiguous, or two of its instructions conflict, pick the choice that fits the tree and the requirement best and record it in `summary` as `assumed: ...`. The reviewers check that choice later. A person is asked only when every choice would break something the requirement names and neither the requirement nor the tree shows which one is meant.

[reading with a reader]
