# Questions to a person

Part of the [swarmloop architecture](../ARCHITECTURE.md); its rules in Part 1 apply.

**Target.**
Rule 8.
1. A question reaches a person only after every planner below them has tried.
2. It shows whole, with where it came from and each planner's line.
3. An answer is matched to its question, goes back down to the step that asked, and the step takes it in its next visit.
   The answer says who decided it: the server heads it "The planner decided:" or "The person answered:" from the source its sender gives, and an answer handed on keeps its head.
   A planner relays the person's words only with their message of the turn named; what it decides itself it answers as its own.
4. A question the person has answered is never asked again, except an ask of pictures that names the visit it is for (rule 5), which is a new question.
5. A question may carry images (run files, each with its route) and say who approves it.
   A question the person approves passes every planner without deciding and reaches the person with its images, through the backlog planner in a backlog.
   A question the planner approves is answered by the top planner (the backlog planner, or the run's planner without a backlog) and never reaches the person.
   A question that names no approver is as above.
   The same words over other images are a new question; the run waits on its open question as any run that asks does, with no state or wait of its own.
   A picture's OK is such a question.
   A plan's pictures are asked in one question that names each picture by its page and state, and one OK approves them all.
   Only the pictures drawn again are asked again.
   Each new picture is held with words (`New look`, its page, state, size and scheme), and after a picture of a whole page comes the page as it is now in the same size and scheme, when there is one, as `Now`.
   A `Now` picture is never a drawing, so it never becomes an approved look.
   Where the person or a planner approves, a drawing that no ask has shown is asked before the plan is done, and one already asked is not asked again.
   When the answer to a picture ask is neither an OK nor a change, the agent asks again in the plan result's `askPictures`, never in `questions`.
   The server asks through the same path with the agent's explanation under the question, the same approver, and the pictures redrawn in the visit, or else those of the last ask.
   Each such ask names the visit it is for, so it waits for a new answer also when its words and pictures repeat.
   Every picture ask has one entry with its pictures in the plan chat of the run that asked, and the entry of an epic planner's question about a part carries the part's pictures too.
6. A question its planner may not be asked again (the door refuses the planner's turn on the same input) goes up as itself, as the planner's own escalation.
   Its answer comes back to the step that asked, never to `plan`.
   The escalation of a run that is not a part carries the planner's earlier answer to the same question as the planner's line next to it, for the person to read.
   A part's escalation shows that earlier answer to the epic's planner next to the question, which it reads before it answers or passes the question on.
   It is matched on its question, not on the planner's answer added to it, so a person who answered that question is not asked again.
7. An answer is taken at any time, whether the run works or stands still, by one path for the three doors: the answers API, a person's message to a run with an open question, and a planner's `answerRun`.
   All three go through `RunAnswersService` into `recordAnswers`, which reads the latest `answers` document and inserts the next one in one transaction, so two answers given at the same moment both stay.
   `answer` is not a busy command: only start, resume and rebase are refused while a run works.
   A run that stands still goes on as before, and a run that works reads the answer at its next pass or step.
   An answer closes only the questions it names; the others stay open.

A person is asked only for spending, a picture OK that the person approves, and what a planner passed on with its reason.
A run that cannot go on is held by the nearest planner, and a person holds it only after a pass-on (rule 24 of ARCHITECTURE.md).
A part's questions, hand-backs and `PIPELINE_UNFIXED` still go up the one question chain of rule 8, not through a stop.
