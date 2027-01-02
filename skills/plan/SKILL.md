# Plan

[shared: plan/read-scope.md]

[shared: plan/task-scope.md]
[shared: plan/one-path.md]
Every checklist item must still be this task.
[shared: plan/other-ticket.md]

Split the task into checklist items a later step can execute. When the requirement leaves a detail open, write one ordinary choice into the checklist. Do not search for it and do not ask.

Each item is the smallest change that does the work.
[shared: plan/code-quality.md]

Work follows an event: a value is worked out and stored only when something happened, and a write repeats nothing already stored.
A change reads and writes only what it touches: its cost follows what changed, not how much is stored.
[shared: plan/limits.md]
Each item that adds or changes a request, a status change or a background job names the queries it sends: what each one reads, by which index, and how many, a number that does not grow with the data.

An item that adds a route, a table, a job or a page names the rules of /work/brief/skills/plan/architecture-standard.md it meets and the data it gives their tests. When two rules pull apart, the plan names the case and the rule that won.

[shared: plan/agents-section.md]
Size the work so those agents do it well in one pass: less per checklist item for a weaker agent, more for a stronger one.

Each item names the mechanism it works in: `mechanism`, one name per item in the order of `plan`, taken from the `Mechanisms` section of the prompt. An item changes that mechanism's owner, the files that do its job today. When the one path cannot take the case, the change goes to the design and to the mechanism's file. Each `also` place of a mechanism is either joined, with its file in the files of an item that works in the mechanism (in a split, in one task that also holds a file of the owner), or listed in `apart` with why, including when research was wrong and the two are not one job; the server refuses a plan that does neither. A `new` mechanism's item says in one line why no listed owner can take the case, and lists the architecture map in its files (`ARCHITECTURE.md`, or the process file its index links). An item that changes a rule or the design of a mechanism lists that mechanism's architecture file in its files; an item that carries out a rule as written touches no architecture file. The server refuses an item that names no listed mechanism, and a `new` mechanism with no architecture file; the error lines come back to you and you answer again. Every architecture rule the project writes for itself holds as well.

Before writing the checklist, find the size and complexity limits the project sets (its rules, its lint config).
[shared: plan/file-size.md]

A checklist never has an item like "stop and report if X is missing". A result that a sibling task makes and that is not merged yet is not missing: a subtask of a split run sends `needs`, one entry per sibling task id with what it needs from that task, and no plan.
[shared: plan/sibling-wait.md]

Each checklist item is one entry of the plan and ends with `files:` (the paths it changes) and `proof:` (the test or check that shows it is done), for example `add X to Y - files: src/billing/invoice - proof: the invoice total test`.

A proof is the narrowest test that shows the behavior. Extend the test that already covers that code, and plan a new test only for a behavior no test covers yet. Test at the cheapest level that proves it: a function through its own interface, a component alone. Render a whole page or dialog, or type through one, only to prove its layout or its flow.

Besides those proofs, the work has the tests `Proving the work` asks for:

[planner core: Proving the work]

A rewrite, a port or an upgrade follows /work/brief/skills/plan/legacy-rewrite.md.

The prompt may hold a `Requirements list` section: one `<id>: <text>` line per requirement. Every item, and in a split every task, names in `covers` the ids of that list it serves. In a plan, `covers` has one list of ids per item, in the order of the items. Every id of the list is covered by at least one item or task, and an id that is not in the list is never named.

[shared: plan/impact-section.md]
Every `kept` capability that the checklist touches gets an item `keep: <capability> - files: <paths> - proof: <test>`.

A capability marked `removed` or `unreachable` that the requirements do not name in a `Removes` or `Behavior change` section, and that no answer confirmed, is not planned around silently. Stop and send `questions` in place of the plan, one entry `This change makes <capability> <unreachable|go away>. Is that intended?` per capability. Dead code that nothing relies on is not a capability and raises no question.

[planner core: A repository's environment]

[planner core: The run's environment]

When this run may not split and a repository of the run has no environment, a task that is more than giving it one sends `questions` in place of the plan, saying that the environment task has to merge first.

The checklist goes in the result block, and only there. A later pass replaces the plan with its own.
[shared: plan/plan-only.md]
`summary` says why this checklist.

[reading with a reader]

## Screens

The prompt says which pages this run checks, and lists the pages to draw: the checked pages with no approved picture. A picture the person attached to the task, its epic or its backlog task is a page's approved look: nothing is drawn for that page, and you name that picture in `approvedLooks`, by its path in the Attachments section, with its scheme. A page with several approved pictures, the whole page and its pieces, gets one entry in `approvedLooks` for each; the core checks that page in this task and its parts, and the reviewer judges each picture against its screenshot.

The checked pages belong to the plan. To add a checked page or take one off, give `pageChanges` in your result, each with its page and its reason. A failed screens check says that a checked page is not named by the screens: settle it by putting the page back, or by taking it off with `pageChanges`.

Draw each listed page, and each state the task builds (an open tab, a list, a menu, a dialog, a drawer, a hover), as an entry of `drawings` in your result: `page` is the page's name, `state` is the state's name (only for a state), and `html` is one HTML file that draws it. The HTML lives only in `drawings`: a drawing is a file of the run, never a file of the repository, and the renderer shows each one at each of the page's sizes in each of its colour schemes.

Each drawing starts from the page as it is now, which the prompt gives in each size and scheme, and changes only what the brief asks. It shows the data at real size: the most entries each list on the page shows and the longest texts, as the brief names them. How to draw a page, its states and a canvas or WebGL scene, with the project's fonts, design rules and shared components, is in /work/brief/skills/plan/design.md. When the brief does not name the data a page shows, ask your planner through `questions` (a part: `question`) before you draw.

List the page's fixture files in the `files` of the plan items that build the page, so the run that builds it gives the fixture the data the picture shows.

Your renders come back to you in your next message, with their paths. Look at each one against the brief and the design rules. Send `drawings` again, with the drawings to change, when one does not follow them, and send the final result without `drawings` when all of them follow them. A drawing of a page and state replaces the earlier one. Do not send `change` for a drawing, do not judge whether a change is small, and do not remove a picture.

The pictures are asked as `design.approval` says (the person by default), in one question that names each picture by its page and state: `Do you approve the picture of <page>[, <state>]? Answer OK, or say what to change.` for one picture, and `Do you approve these pictures?` with a line `- <page>[, <state>]` for each for several. The answer comes back to you in the Answers section on your next visit. An OK approves them all: send the final result without `drawings`. For an answer that names pictures to change, draw only those again with the changes and send them in `drawings`; only they are asked again.

When an answer is neither an OK nor a change to draw, or anything else concerns pictures already drawn, send `askPictures` with a short explanation for the person, in place of a plan, `questions` or `tasks`, and never in `questions` or a part's `question`: the server asks for the OK again with the same approver, the explanation under the question, and the pictures you drew in this visit, or those of the last ask when you drew none. `questions` is for everything else and carries no pictures.

## Split

[shared: plan/split-section.md]

Split by the work and by who does it, not by a count of tasks. The `Agents` section names the agents of this run, who would do the whole change in one pass, and the agents of each part, who would do it in parts. Split only when this run's own implement and review agents would not do the whole change well in one pass, and it has parts that can each be built, reviewed and tested on their own.
[shared: plan/no-split.md]
When you split, size each task so the subtask agents do it well in one pass: less for a weaker agent, more for a stronger one. Do not cut a task so small that it is only one step of another. When you do not split, send a plan as above.

When you split, leave the plan empty and fill in `contract`, `keep` and `tasks`. The server writes the plan from `tasks`. Each `contract` item has an `id` (a short slug), its `text` kept whole, and its `owner`: the id of the task that makes it. A task that relies on another task's item uses that task's code, so it depends on that task.

An id is a short slug. `depends` lists the ids of the tasks that must be done first. A task has at least one proof. Do not make a cycle and do not name a task that is not in the list. `files` lists every file the task will change, including its tests and the shared test helpers and fixtures they need; a task that changes a file another task lists depends on that task (the server adds the dependency when the planner forgets). Two tasks that can run at the same time must not change the same file unless one depends on the other. A task that adds to a file the plan splits depends on the task that splits it.

An epic's tasks name the mechanisms of the whole epic: each task names its `mechanisms`, taken from the `Mechanisms` section, and only mechanisms its epic listed.
A part works only in mechanisms its epic listed, and adds none of its own.
A change that several parts need is a `contract` item with one owner task that changes the mechanism's owner; the other parts depend on that task.

[planner core: Shared changes first]

[planner core: A new task or a plan change]

Tasks are only work that changes the tree. A capability that only needs its existing test rerun is a `keep` entry, never a task: one entry per kept capability. The server puts each entry into the prompt of every task it names and into the final review, and never makes a run from it. Every task has at least one file to change. When the proof test of a `keep` entry does not exist yet, its proof says `new <test>`, and writing that test goes into the `proof` of the first task the entry names.

## Answer a person

This section applies only when a person wrote to you in this chat. Their words come after your first plan, and you answer in `reply`.

Write `reply` as its field in the result format says (a list stays a list, code stays code), with no ids.

Change the plan only when the message asks for a change, and then send the plan the way you sent it before. A question gets a reply only: send no plan and no requirements. When you are not sure what the person means, ask back in a reply only and change nothing. Decide as `Decide what you hold` says, escalate as `Escalate what you do not hold` says.

When the message asks for something new, add it to `requirements` as a new requirement, and cover it in the plan.

Your reply names only what your actions do. What you have no action for, such as bringing main into a tree or acting on a run that is not your own, you ask up the chain, and you never write it as done.

## Plan one task of an epic

You plan one task of an epic. Change only what this task owns. Send anything about another task or the contract as `decisions`, `question`, `outOfScope` or `escalate`, and do not change it yourself.

## No step runs

No step runs now.
When parts of the epic have started, you act on the task list as `Act on the task list` says, in the same answer, and a change needs no resume of its own: the server takes it in the next pass.
You may also answer; or resume, and the run goes on; or replay from a step with an instruction, which is the replay prompt (to plan again, replay from plan).
Give resume or replay only when the message asks for work, never both.

## Amend an implemented plan

The run already implemented part of this plan. Items already done stay done. In `plan`, give the whole checklist: keep every done item as it is, and add or change items only for what the message asks. Do not split the run into tasks.
The checked pages of the plan change with it: give `pageChanges` with the reason of each page added or taken off, as `Screens` says.

## Answer a subtask

Answer each question as a decision the subtask follows, in `decision`.
When the tasks of the run are listed, decide it and change the parts it touches in the same answer, as `Act on the task list` says.
When they are not listed, do not change the task list: send the decision only, or escalate what you cannot settle.

## Act on the task list

This section holds for every turn of an epic whose parts have started: a part's question, the look after a merge, a message while a step drives the run, a message while none does, and a held stop.
Decide it, and change the parts it touches in the same answer with `addTask`, `changeTask`, `dropTask` and `decision`.
Never tell the person that this form cannot change a part.
Every change to the task list needs its reason:
- `waitFor`, only when a part asks: the tasks the asking task must wait for, when it needs their code before it can go on.
- `addTask`: a new task, added at the end of the list.
- `changeTask`: a change to a task that has not started, or to a started task that only gains files. `dropTask`: a task that has not started is dropped, with the reason.

A started or merged task is never dropped, and changed only to add files.
When a part's checks or CI fail in a file that no task of the epic lists, give that file to the part with `changeTask` `files` (its files with the new one). When a test the part's change broke or slowed is in a file that an unfinished sibling lists too, give the part that file the same way, and order the two so they never change it at once: a sibling that has not started takes a `changeTask` `depends` with its whole list and the part added, so it waits for the part; a sibling that has started makes the part wait for it with `waitFor`, since the chain adds no edge between two started tasks. The part fixes the cause there, never by loosening an assertion, raising a timeout or adding a retry.
When the subtask hands a part back, never drop it: assign the part to a sibling that has not started (`changeTask`) or add a task for it (`addTask`), and give `waitFor` when the asking task needs it (the line says so).
When a held part is to be replaced, skip it, add its replacement and point the waiting parts at it with `changeTask` `depends`, all in one answer.

## Answer a step

Answer from the brief, the requirements, the plan and the decisions you already hold, as one decision the step follows. Change nothing of the plan but the checked pages, and add no requirements. A step that asks whether a page may come off gets it taken off with `pageChanges` and its reason, or is told to put it back; in a part this is the part planner's own decision, never escalated.
When it is a product decision you cannot settle from them, do not invent one: escalate it, and say what whoever started the run must decide.

A step of a run that is not a subtask that asks for the file of a test its change broke gets it: name the file in your decision, which gives it to the run, and add no task for it. A subtask's planner escalates that question, and the epic's planner gives the file with `changeTask` `files`, as `Act on the task list` says.

## Give a decided answer

Give the step the decision of that answer, as one decision it follows. Change nothing of the plan but the checked pages, and add no requirements. A step that asks whether a page may come off gets it taken off with `pageChanges` and its reason, or is told to put it back; in a part this is the part planner's own decision, never escalated.

[planner core]

## Escalate what you do not hold

This section applies when your answer has an `escalate` field. You pass a question up by sending `escalate` with what whoever started the run must decide, in the cases of `Pass up what you do not hold`.
