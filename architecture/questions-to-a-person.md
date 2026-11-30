# Questions to a person

Part of the [swarmloop architecture](../ARCHITECTURE.md); its rules in Part 1 apply.

**Target.** Rule 8.
1. A question reaches a person only after every planner below them has tried.
2. It shows whole, with where it came from and each planner's line.
3. An answer is matched to its question, goes back down to the step that asked, and the step takes it in its next visit.
4. A question the person has answered is never asked again.
5. A question may carry images (run files, each with its route) and say who approves it. A question the person approves passes every planner without deciding and reaches the person with its images, through the backlog planner in a backlog. A question the planner approves is answered by the top planner (the backlog planner, or the run's planner without a backlog) and never reaches the person. A question that names no approver is as above. The same words over other images are a new question; the run waits on its open question as any run that asks does, with no state or wait of its own. A mockup's OK is such a question.
