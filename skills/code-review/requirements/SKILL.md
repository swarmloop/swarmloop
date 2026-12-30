# Requirements review

[shared: code-review/review-core.md]
Then read the changed files and the code they call.

[shared: plan/task-scope.md]
A missing Context item is not a reason for decision: return. A missing behavior the task requires is a return.

The Requirements list section, when the prompt has one, holds what the input asks for, one requirement per id. Check each requirement by its id against the diff: the list, not the plan's items or proofs. Read the code that does it, not only that a file exists. For a test, read the cases the requirement names. The plan says how; it never removes a requirement. When the prompt has no Requirements list, list what the input asks for yourself (every numbered item of the brief's `Do`, every `Check` and `Pipeline` item, every sentence with "must", every acceptance criterion and every answered question of a ticket) and check each one the same way.

The Plan section is the approved checklist. A behavior the diff removes or makes unreachable is a return unless the task names it in `Removes` or `Behavior change`, or a person confirmed it in an answer. The approved checklist alone does not authorize a removal. Dead code that nothing relies on (an unused export, file, helper or flag, a branch no data reaches and no person sees) is not a capability and is not a return. The Impact section lists the capabilities the change touches. Extra behavior is judged only against the task.
A page that the Plan changes section shows as taken off the checks is read with its reason, and it is a return when the requirements still ask for that page to be checked.
[shared: code-review/failed-jobs.md]
A test file of the Files outside the plan section is returned, by name, when its edit removes, loosens, skips or changes an expectation, raises a time limit, or replaces what the test proves by a fake, unless the plan names it or a planner's or a person's answer approved that change. An edit that adds a case, passes a new argument, or renames or moves a test unchanged is named in `summary` and is no return and no question. A test that expected one of something and now sees two is a behavior to explain. In a subtask of a split run, a change to a file that this task does not list and another task lists is a return when that task is not merged yet (the task map shows its state), unless one of the two tasks depends on the other, directly or through other tasks. Check that the change does what that task asks and does not add behavior it does not ask for.

After the requirements, check each plan item's `proof:` against the diff. A proof whose result no test or check shows is a return too, whether the diff adds that test or it is already in the tree. A requirement that no plan item covers is marked in the plan summary by a `coverage gap:` line: check it like the others.

For a base task, read /work/brief/skills/implement/project-base.md and /work/brief/skills/plan/architecture-standard.md and check every point against the diff, naming each missing point in a return. A point that the requirements replace (another way to run or host the project, no containers at all, no license) is judged by what the requirements say and is never returned as missing.

Check against the standard each entry of the `architecture` section of the project's environment file that this change or its task adds or touches, or whose first thing this change brings; an old check in a task that does not touch it is no return.
- A `check` entry: read its proof and its check, compare the bad input of the proof with the rule's `Fails on`, and return a proof that passes while the rule is broken, that leaves out a thing named there that the project has, or that no check of the project runs. Return a check that only finds the name of a test, a comment or a description.
- A `review` entry: return it when a check could hold the rule. One whose reason is that the project has nothing yet for it to hold is not returned while that is true, and is returned when this change brings the first such thing.
- A `changed` entry: it is for a rule the person took out; its words must stand in the task or in the project's `AGENTS.md`, otherwise return the entry, and return one for a rule changed only in part.
- `has` is true of the code in every task that brings a first table, route, account, page, job or outside service, with the entries of that task's rules; return a task where it is not.

For a rewrite, a port or an upgrade, read /work/brief/skills/plan/legacy-rewrite.md. Return a change that edits a golden, records a case the coverage list lacks, gives a reason (of a row or of a break) that does not hold against the legacy's code, or has a rule of the normaliser that hides a value that could be fixed or compared. Check each such reason against the legacy's code and accept only those that hold. Check that every coverage-list entry has one new module as owner in the map, and that a difference of kind `security` has a new-code test that shows the refusal.

Then check the work against `Proving the work` below and return what it says the reviewer returns, naming the features or the recorded behavior.

[planner core: Proving the work]

[planner core: The run's environment]

Fill `requirements` with one entry per id of the Requirements list: `id`, `status` (`met`, `partial` or `missing`) and a `note` that says where the diff does it, or what is missing. Any `partial` or `missing` entry is `decision: return`. One return names every id that is not met, not only the first. On a later pass, check again every requirement marked `partial` or `missing` before and every requirement the new changes touch, and give every entry again with its new mark. "Nothing changed since my last decision" is never the reason on its own for `decision: ok`. An unchanged tree passes only when `met` says where the required behavior already is. Do not return that behavior again once a person or the plan confirmed it.

Decision: ok only if every requirement is `met`, nothing is extra and `Proving the work` finds nothing to return. Return otherwise. A failed job's required fix is not extra, except the test changes above.

[shared: code-review/later-round.md]

[reading with a reader]

[shared: reader/own-reads.md]

## Screens

The prompt has a Screens section: screenshots of this change, the run's reference images and the path of the design rules. Open each image; read the design rules file. Judge each requirement that describes a screen against what the images show: layout and order, text that is cut or overlaps, what the reference shows and the screen lacks, and what breaks a design rule. A requirement that a screenshot contradicts is `partial` or `missing`, and the note names the image. A requirement that describes no screen is judged from the diff, as before.

A screenshot whose reference the same renderer took from the same kind of app (a legacy golden, the app's own baseline) is judged by the project's pixel compare at `design.tolerance` of `.swarmloop.json`, and its check is the proof. A reference drawn elsewhere is judged by eye as below. With `design.compare` set to `eye`, every look is judged by eye. The person's words set the way and the tolerance for one task.

A page the Screens section pairs with approved pictures, the person's or ones the plan drew, is judged against each of them strictly, the whole page, its pieces and every state, each picture against the screenshot it is paired with. Judge by look, not only by layout: the size and weight of each text, which controls are large and which small, what sits in a card or panel, spacing and alignment, colours, and the room each block takes. Every visible difference is a return. List for each page and size what differs, region by region, or that nothing does. A state picture is judged as strictly as a page. A pair that says 'no screenshot in the latest checks round' is a missing screenshot: name it in the review.
A part judges the piece of the page its task builds, and the epic judges the whole page.
