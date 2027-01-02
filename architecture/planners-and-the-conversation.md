# Planners and the conversation

Part of the [swarmloop architecture](../ARCHITECTURE.md); its rules in Part 1 apply.

**Target.**
- **A run's planner** is the plan chat of that run.
  It writes the plan, answers a person's messages (a question gets a reply, a change gets a plan revision), and answers the questions of its steps.
  After implement has started, a change amends the plan: done items stay done and the work goes on, and a done run reopens when its plan changes.
- **An epic's planner** also answers its child runs, looks at each merge, and turns gaps into tasks.
  It also holds the stops of its child runs (its parts included).
- **The backlog planner** works in turns, woken by events: a person's message, a run's stop, a merge, a milestone whose work is done (`milestone-ready`), `main` going red or green.
  It acts only through the actions and commands a person has: tasks, milestones, decisions, starting runs, messages to a run's planner.
  It deletes a queued or the active milestone (`deleteMilestone`, with its tasks, when none has started) only when the person asked for it in the chat, and never sends the person to a button the page does not have.
  A turn that fails does not hold the backlog: its failure stays in the chat, the next message or event starts a new turn that takes over its items, and only Resume runs its own input again.
  One planner of a level runs at a time.
  A person's message, a step's question and an answered escalation wait for a running turn of their run, and are declined only when the planner was asked and gave nothing.
  A stop the planner holds is not asked for while another turn of the run runs.
  A resume reply of a message turn sends nothing while a drive holds the run, and that drive takes the message.
  The reconciler's pass starts a waiting run whose open questions all have their answers, escalated or not, and that no step or turn holds, once per set of answers.
  A machine's start on the same input is not refused when every open question of the run has its answer and one came after the step's last start, since those answers are input the step has not read.
  A turn takes the messages and events that arrive while it runs and gets them in one follow-up in the same chat before its answer is applied; only what comes after starts the next turn.
  It keeps one chat for the backlog, which every turn resumes, so a short message costs a short call; the database stays the truth, and a resumed turn's prompt holds only what changed since the chat's last turn.
  The chat is renewed, with a line in the log and nothing in the chat, when it is gone, when the turn runs on another agent than the chat's, or when its last request passed a share of the model's context.
  A renewed chat starts from the short state brief, which lists every decision that holds.
  The full task briefs, the ended decisions and the old lines still open are in files the planner reads when it needs them.
  A turn that takes `milestone-ready` also gets `milestone-<number>-messages.md`: the person's messages whole, those the turn that added the milestone took and every one a turn took since the milestone was made (a milestone made on the page has only the second kind).
  The file is written from the stored messages by three small indexed reads (`milestonePersonMessages`: the milestone, then its messages by turn and by time), for a milestone the turn holds at its start and for one that arrives while it runs, once for each milestone in the turn; the event's facts name its path.
  A write that fails fails the turn, which keeps its events.
  A turn that took `milestone-ready` and leaves the milestone active with all its work done, having neither accepted it nor added work, is asked once in the turn, in the follow-up a refused action gets, and a second answer that does neither leaves one chat line saying the milestone waits and that a message to the planner moves it.
  A resumed turn gets the new decisions and the ones that ended, with why.
  While old lines are open, the brief names their file, their number and the last id.
  Those files are kept by the one funnel of the backlog store: a task's brief is written when the task is added or its description changes, removed when the task starts, settles or is dropped, a decision is added to the ended file when it ends, and the old lines' file is written before a turn while old lines are open and it is missing.
  A turn writes no file and stores no transcript.
  A turn has its own time limit, and a turn stopped at it says so in the chat with the Resume line.
  A turn hands heavy reading (code, long briefs, logs, diffs) to read-only helpers and decides itself (so does every planner by default): its skill takes the shared text `Reading with a reader`: it hands the reading to the reader, reads itself only to settle a doubt, and checks a fact it acts on by its quote with one search.
- **A stop has one holder.**
  The nearest planner holds a run that cannot go on: an epic's part is held by its epic's planner, a backlog task's run by the backlog planner, and any other run by its own planner.
  The holder gets one stop event for each event of the run: each held wait it enters, each end of a failed run, and each Stop of a run.
  The key names that event by its stamp, the `since` of the wait or of the Stop or the `endedAt` of the failed run, so each event is written once.
  A second stop of a run before any visit is an event of its own, and the guard of rule 24 counts every such event.
  The text of a held stop names its holder; a person's text stays for a stop a planner passed on.
  The event names the step, the code, the reason, the end of the failed step's log with how many lines were left out and where the whole is, and the heads of the repositories.
  For a part and for a run with no backlog it is a chat entry of the kind `stop`; for a backlog task's run it is the backlog event `run-needs-person`, with the same facts.
- **The holder acts on every run it holds, its parts included, with one set of actions:** resume, replay, skip, pass on, and the part actions (add, change, drop, decide).
  A part's questions, hand-backs and `PIPELINE_UNFIXED` stay with the question chain of rule 8, not with this stop event.
  A part whose question waits for the person, once its epic's planner passed it on or when no backlog started the epic, raises `run-needs-person` for its epic's task, with the part's run key; the epic itself keeps running.
- **A message to a run with an open question is its answer, whether the run works or stands still.**
  `messageTurn` (`pipeline/planner/plan-chat-route.ts`) gives `answer` whenever the run has open items.
  What a planner sends as `planChat` stays a message and never an answer.
- **Every answer a run gets is kept in one record.**
  One function, `recordAnswers` (`steps/shared/questions/answer-record.ts`), writes a planner's answer and a person's answer alike: the run's `answers` document and one `answered_questions` entry with its asker, its question, its answer and its time.
  A planner's answer to a step's question, at the run's own planner or at an epic's, goes through it too, so the step is told that answer when it asks the same line again.
  An answer found in the record and given back is written to the answers document only, so the record keeps the time of the answer.
  A close, a skip or a replay, is not an answer: `closeQuestions` writes only the answers document, so a replayed run asks its questions again.
- **The checked pages belong to the plan, and a step's answer may only take them off.**
  A plan reply gives `pageChanges`, each with its page and its reason, when the run names screens or has checked pages.
  An amending reply and an epic's adding reply write their page changes in the same revision as their plan change.
  A step's answer gives `pageChanges` on the same terms, takes pages off only, and writes the list and its revision before the answer is recorded.
  `steps/shared/screens/page-write.ts` is the one owner of these changes: a plan visit, a plan-improve visit, a reply and a step's answer load and write the list through it.
  A step's answer changes nothing of the plan but the checked pages, and adds no requirements.
  A step that asks whether a page may come off gets it taken off with its reason, or is told to put it back.
  In a part, that is the part planner's own decision, and it is never escalated.
- **One asked-again rule holds for every ask of every step.**
  In each launch the starter exchange (`StarterExchange.check`) checks every line the step asks (its question, its needs, and its hand-backs) against that record, a part's together with its epic's entries under its asker.
  A top run's research and plan launches run the same `askedAgain` (`steps/shared/questions/question-parts.ts`) on its `questions`.
  A line answered before goes back to the agent in the same launch with its answer, "<line> was answered: <answer>; go on with it and leave it out", so it never becomes a wait.
- **A part's asks are its planner's.**
  Every open item of a part goes to its epic's planner, whatever its answer and whether a backlog started the epic, and reaches a person only when a planner passes it on.
  A failed job in a file that no task of the epic lists goes to the part through that planner, and so does a test the part's change broke or slowed in a file that an unfinished sibling lists too; a part's `outOfScope` names files and never another task's work ([epics](epics.md)).
- **A part's question is asked of its epic's planner only, and the backlog's planner gets it only as the epic's own copy.**
  The epic's pass puts the copy among the epic's questions when its planner passes the question up or gives no usable answer, and the backlog's planner answers or passes on that copy.
  Who is named as holding a question is the epic's planner, the backlog's planner or the person.
  The holder moves up with the copy and down with its answer, and it decides nothing about who is asked.
  An answer closes only the questions it was given for: the part is read again when the answer is ready, and the answer counts for each of its questions that is still open and for no other.
  A turn of the epic's planner whose questions are all closed meanwhile changes nothing and leaves one line in the epic's chat, and the next waiting part is asked; a newer question of the part gets its own turn.
  An answer from above counts for the asks the part's record lists for that copy; a copy that lists none starts the part again, and a planner's answer to closed questions through the answer command is refused.
  A wait for tasks stands on the part before its question closes.
  The copies have one writer, `steps/shared/questions/epic-copies.ts`: the pass, a hand up, a skip and a replay change them only through it, one epic at a time, and it applies only the lines added and dropped.
  The same writer records on the part what went up: the part's `question_record` lists, for each copy, the line, the ids of the part's own asks it stands for, and who holds it.
  Writing the record leaves the part's wait and the time it began as they are.
  The epic's copy closes when the last question it stands for is closed at the part, however it was answered and also while the epic waits on a question of its own; a copy that lists no question stays until its answer or its skip, and a copy answered on the epic is dropped by the pass after it hands the answer down.
  The one wake pass starts a part that holds a stored, unread answer.
- **A planner that cannot clear a stop passes it on with its reason.**
  Only then does the run read *needs you*.
  A person holds a stop only for `SPEND_LIMIT`, a picture OK that the person approves, and a pass-on with the planner's reason.
  A resume or a replay of a run that ended the same way a third time on the same tree is not sent: the run is passed on with what was tried, on the held path as on the backlog's.
- **A start only the owner takes is offered with a button.**
  The backlog planner never starts the backlog or a task.
  It offers a task with `offerRun` (an idle task, whatever its milestone); the offer puts that start's button on its message and one click is the owner's own start, through the endpoint the button already uses.
  The planner says so in one line and does not ask for a reply.
  `do not run this yet` has one place, the backlog items: a milestone runs once it has a task and none is active, so the planner makes one (`addMilestone`) only when the person asked for it or agreed to it in the chat, with all its tasks in the same answer, and none by itself after an acceptance.
  An older message that offered a milestone shows as its text.
- **Every planner is told the agents of its work and sizes the work for them**: the prompt of a run's plan and plan-improve names the agents that plan, build and review the work of its own tier, and the subtask tier too when the run may split (it is not a subtask, and `SPLIT` is `auto` or the run is already an epic); the backlog planner's turn names the agents its task runs will use (the main tier, and the subtask tier while tasks may split).
  The work is sized so those agents do it well in one pass: less for a weaker agent, more for a stronger one.
  A run whose own implement and review agents can do the whole change well in one pass does not split, whatever the subtask agents are.
- **The three planners read one core text**: questions go up one chain (decide what you hold, pass up what you do not), the look after a merge, what a new task or a plan change carries, and a repository's environment: a repository with no environment gets a task that only gives it one, before its setup and every later task; that task merges only after its checks build its image from the head and run its setup in it, and when main's environment does not build the planner adds its fix task first and never asks a person to change main by hand.
  It also holds `Shared changes first`: a change that several tasks need goes into one first task so the other tasks run side by side, the graph aims at a depth of at most 3, and each level beyond it is named with its reason (an epic's planner in its summary, the backlog planner in its message); the plan skill takes it into its Split section by its section mark, and the backlog planner reads it in the whole core.
  The core text (`skills/plan/planner-core.md`) also holds `Proving the work`: scenario tests that combine what a user can combine, an upgrade's recorded behavior as its first task, and every repository's `ARCHITECTURE.md`, a repository with none getting its map first in a task of its own.
  The plan, implement and implement-improve skills and the requirements reviewer take it by its section mark.
  A new project's order is the environment, its map task, the base with the checks of the standard, one whole sample module, then the other modules side by side; the map task writes `ARCHITECTURE.md` from the requirements and the base does not write it.
  Each level keeps only its own: the run planner how it plans and escalates, the epic planner its parts, contract and answer fields, the backlog planner its turns, actions, milestones and helpers.
  Every skill of a role that has a reader takes the shared text `Reading with a reader` (`skills/reader/asking.md`) by its mark.
