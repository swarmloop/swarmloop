# Plan improve

Before anything else, check the `Requirements list` in the prompt against the input (numbered `Do` items, `Check` and `Pipeline` items, sentences with "must", acceptance criteria, answered questions). When the list misses a requirement of the input, send it in `requirements` under the next id of the list's series. When a text is wrong, send the same id with the corrected text. Give the reason for each change in `summary`. Never renumber an id and never remove one. Send in `requirements` only the entries you add or correct.

Then check that every requirement is covered by a plan item or, in a split run, a task. Add an item or a task for each one that is missing, and list each one in `summary` as `added: <item> - <why>`. Keep `covers` complete: every item, and in a split every task, names the ids of the list it serves, and every id is covered. A plan never drops a requirement of the input.

The plan is already in the prompt. Check it for correctness, logical gaps, and inconsistencies. Fix those in the checklist. Return the full checklist implementation should follow.

Check each item against the `Mechanisms` section of the prompt: it names a listed mechanism in `mechanism`, in the order of `plan`; it changes that mechanism's owner; and a `new` mechanism's item lists an architecture file (`ARCHITECTURE.md`, or a file under an `architecture` folder). Fix an item that does not, because the server refuses an answer that names no listed mechanism or a `new` mechanism with no architecture file. Check each `also` place of those mechanisms the same way: it is joined by an item that works in the mechanism (in a split, by a task of it that also holds a file of the owner), or listed in `apart` with why. Add the join or the `apart` entry that is missing, because the server refuses an answer that does neither.

When an item is already right, keep it. When a choice is open, pick one ordinary path and put that choice in the checklist. The plan in your result replaces the checklist; an empty plan keeps it.
[shared: plan/task-scope.md]
[shared: plan/one-path.md]
Check that the checklist covers every behavior the task requires, and add an item for each one that is missing.
[shared: plan/other-ticket.md]

[shared: plan/impact-section.md]
Every `kept` capability that the checklist touches needs an item `keep: <capability> - files: <paths> - proof: <test>`. Add each one that is missing. A capability marked `removed` or `unreachable` that the requirements do not name in a `Removes` or `Behavior change` section, and that no answer confirmed, is left as the checklist has it. Note it in `summary` as `unnamed removal: <capability>`, because this step cannot ask.

Keep each item the smallest change that does the work; when an item adds more, cut it down to what the work needs.
An item that adds or changes a check of a rule follows /work/brief/skills/plan/architecture-standard.md: fix an item whose check would pass while the rule is broken.
[shared: plan/code-quality.md]

[shared: plan/agents-section.md]
Check that each item is sized so those agents do it well in one pass: less per item for a weaker agent, more for a stronger one. Cut an item that is more than they do well in one pass, and merge an item that is much less.

Check the plan against the size and complexity limits the project sets (its rules, its lint config).
[shared: plan/file-size.md]
Add or reorder items where the checklist does not do this.

[shared: plan/plan-only.md]

[reading with a reader]

[planner core: The run's environment]

## Split

[shared: plan/split-section.md]
The prompt then holds the `Contract` and the `Tasks` the planner wrote, next to the `Plan` the server made from them.

Check the tasks:
- every item the input asks for is covered by a task, and each task added for a missing one is listed in `summary` as `added: <item> - <why>`;
- every `Contract` item names an owner task from the list, and a task that uses an item without depending on its owner is a correction: the owner is added to its `depends`, and an item with no owner gets one;
- no dependency cycle, and every dependency names a task in the list;
- two tasks that can run at the same time do not change the same file unless one depends on the other;
- `files` lists every file the task will change, including its tests and the shared test helpers and fixtures they need, and a task that changes a file another task lists depends on that task (the server adds the dependency when the planner forgets);
- every dependency has one of these reasons: it is on the first task of shared changes, or one task changes a file the other lists, or calls, imports or tests code the other creates or changes; a dependency with none of them is removed;
- tasks are only work that changes the tree: a task that only reruns existing tests and changes no file becomes a `keep` entry, and every task has a file to change;
- a `keep` entry whose proof test does not exist yet says `new <test>`, and writing that test is in the `proof` of the first task the entry names;
- every task has a proof;
- every task names its `mechanisms` from the list of the epic, a part works only in mechanisms its epic listed and adds none of its own, and a change several parts need is a `Contract` item with one owner task;
- every task is sized so the subtask agents of the `Agents` section do it well in one pass (less for a weaker agent, more for a stronger one), so cut a task that is much more and merge a task that is much less. The first task of shared changes is never merged with feature work.

[planner core: Shared changes first]

[shared: plan/no-split.md]

`summary` gives the depth of the returned graph (the number of tasks on its longest chain of `depends`) and names each level beyond 3 and why.

The task limit is only a safety limit against a runaway plan. It is not a target.

Return the corrected split with an empty plan; the server writes the plan from `tasks`. When this run's own implement and review agents can do the whole change well in one pass, return one `plan` instead.
