# An agent visit

Part of the [swarmloop architecture](../ARCHITECTURE.md); its rules in Part 1 apply.

**Target.**

1. **The door** (rule 2) checks the input fingerprint against the last start, the money limit (`MAX_RUN_USD`) for a start that is not a person's, the loop limit and a free agent place.
   A planner's call (a backlog planner turn, a reply or a merge look) needs no place and waits only for the server's pause.
   So does a start whose step already holds its one place through its services (`ProjectServices.withAgentServices`, the request's `placeHeld`): the visit's launches, relaunches and failover included, take no second place and wait only for the server's pause.
   The wait for that one place is stored in the run's state as any start's wait is.
   It records the start.
   Every agent start passes it, a backlog planner turn's included.
   For a turn the fingerprint is its brief, compared with the backlog's last finished turn, and a relaunch of the same turn (after a wait, a crash or a failure) is not a new start; the money limit is `MAX_RUN_USD` on the turn's own spend; the start is recorded on the turn; and a person's Resume goes past the input and money checks.
2. **The launch** resolves the role's agent, from the person's saved agents or else the env lists.
   The saved agents are read at each launch, for the person the run belongs to (a part uses its epic's starter), so a change in Settings holds from the next launch of every unfinished run.
   The same lists name the agent a step shows before it runs, the `Agents` section of a plan prompt, the fallback order after a provider's limit and the cooldown keys that wake a waiting run.
   The copy of the lists on the run is written when the run is created and is history only: no launch reads it.
   A launch under way ends on its own agent; the chat goes on when only the model changed, and a new chat opens with the full brief when the runtime changed.
   An interrupted visit records the runtime and model of its own launch, from the log's call rows.
   It gives the agent system instructions, built at the launch for the runtime that runs it, from:
   - the step's skill;
   - the `AGENTS.md` of each mounted repository, and the design rules of one that names screens;
   - one language rule and the foreground rule.

   Every launch has them, a new chat, a resumed one, a continue and a restart of a lost chat.
   A runtime passes them through its `instructionsArgs`: Claude reads a file in the run's brief folder (`/work/brief/instructions/<step>.md`) and keeps its default snapshot, so a chat keeps one text and a compaction renders it again from the launch.
   A runtime without such args (Codex, Cursor) gets the same text at the head of every message.
   A chat that several roles share (research, plan and plan-improve) keeps the instructions of its first request on Claude, whatever file a later launch passes.
   The launch notes, in the chat's state folder, the instructions a new chat is opened with; a launch that resumes the chat with other instructions passes its file and also puts the same text at the head of its message.
   A launch that resumes a chat opened with its own instructions does not head its message.
   A launch moved to another runtime by a limit gets the instructions of that runtime.
   A launch with no skill (a conflict agent) has only the language and foreground rules.
   The call log shows the instructions followed by the message as the request.

   The message holds only the visit's data and its ask:
   - the requirements brief and the step's declared documents;
   - the run's attachments;
   - for a part of an epic, where the attachments and images of each epic above it are;
   - for a child run, its parent's tasks, results and contract, but only what changed since its last prompt.

   The language rule is built from the `language` in the settings of the person the launch is for: the run's starter (for a part of an epic, the starter of its parent), or the backlog's owner for a planner turn.
   Its first sentence is `Write in <language>, even when the request is in another language.`
   For any language but English a second sentence follows: ``Code, comments, documentation and every other file in a repository, commit messages, and the `change` of a result are in English, unless the project's own rules name another language.``
   With no person, a machine token or no saved language the rule is English, and it is read at every launch, so a change of the setting holds from the next one.
   What goes into a repository, and the `change` of a result, stay in English: the branch, the commit and the merge request title are made from the `change`.

   It mounts the run's worktrees (read-only for reviewers) and the run's log folder, and starts the container behind the egress proxy.
   The copy of a read-only repository stays writable.
   No review diff or fingerprint reads it.
   A part of an epic also mounts, read-only, the attachments and images folders of each epic above it, the nearest first, under `/work/brief/epics/<epic key>/`.
   The chat of the step's session group resumes.
   A launch may give its agent read-only helpers on another model of its own runtime, inside its container and on the same mounts; their cost is the visit's.
   A launch that gives its agent helpers gives the helper its own skill (`skills/reader/SKILL.md`) and leaves the agent every read tool of its own: its skill says when it reads itself.
3. **While it runs**, the stream is parsed and sampled (CPU and memory).
   Each block the parser settles is stored, in order, as an event of the step: a message, a tool call, another block (thinking, a result with only what was not already said, a notice, the line the process ends with), and a marker for each relaunch in the same chat.
   A tool call's full output is stored in its own table, keyed by its event, and is in no payload.
   The raw stream is stored nowhere: it is neither written to a file nor pushed to a page, and only the settled blocks stay, as events.
   Any output, partial messages included, resets the idle timer.
   The step's time limit, idle silence (`IDLE_TIMEOUT_MS`), the per-step token ceiling and the loop detector each end it with a reason.
   What the server decides from an agent's output it reads from these stored events and the call rows, never from an output file.
   A reviewer's and the report's launch records its events under its own step (`code-review-<name>`, `code-review-report`) in the attempt of the code review.
   A reviewer or the report reads preparing from when the round writes its row until its launch, and running after its launch until its visit is stored.
   The code review row reads preparing from the run's entry into the step until its report launches.
   A reviewer's visit is stored once that reviewer and the reviewers before it in the round have ended, and it is finished once its visit is stored.
   Its verdict is its stored review result, never what its agent said.
   The settler's final result is `agent.block` of kind `result`, and its charge comes from the attempt's call rows.
4. **When a provider's limit** stops the agent, the next agent of the role takes over.
   When none is left, the run waits until the limit's reset (a cooldown) and then goes on by itself.
   Paid use past a plan's limit (a team plan's extra usage, bought credits, on-demand usage) is a provider limit too: the runtime reads it from each stream line, the launch ends at once, and the same limit settles as any other.
   It is skipped only when the person turned on paid use in their settings (`paysPastLimit`, off by default, their own and not a server setting).
   A runtime that cannot read paid use has the setting on and locked, and the Settings page and its Connections card say that a spend cap belongs at the provider.
5. **The answer** is the result block, checked against the step's schema plus the server's own checks.
   An invalid answer gets a follow-up, at most two times in the same chat, that lists every error and under each the part of the definition it is about (the field with its type, whether it is required and its allowed values, and for a choice the fields each choice needs and may also give; for a key the object does not take, the keys it takes), or the field list for a block that cannot be read, and nothing of the skill or the rules.
   Errors that say the same of one key in several places are one line with every place, and no line is cut.
   It asks for the result block only, with nothing before or after it.
   A block that reads but that the server's own checks refuse gets a different follow-up: it says nothing of the block was applied, lists each refused item with its reason under the same grouping and definition parts, and asks for the whole block again, with everything still wanted and each refused item fixed or left out.
   An answer that is still invalid after the follow-ups ends the visit, and its errors are kept for the next launch.
6. **The call** is one row of one log (`agent_exchanges`), written at the launcher, the one place every call passes.
   A step's visit and each return to it, each reviewer, the review report, a planner's answer, an epic's merge look and a backlog turn are a row each, and so is each helper a call starts and each failover to another runtime.
   Rows of keep-warm pings, which swarmloop no longer sends, stay in the log as history and read as before.
   A row links the call that started it (a helper's parent), the previous call of its chat and the call it replaces (a failover).
   It holds the planner's level (run planner, epic planner or backlog planner) and purpose, why the call started, its chat (new or resumed, and the minutes since the chat's last call), its runtime, model and effort, its tokens per model (uncached input, cache read, cache write and output) with the prices they were counted at, its own cost, its duration and how it ended: done, failed with its error, a limit with its reset, an outage, refused by the door, stopped by a person or timed out.
   A launch's tokens and cost per model are what its CLI reports as final for the launch; which line carries them and how it is read is the adapter's knowledge (`AgentRuntime.finalUsage`).
   Until they arrive, the usage of each model request is counted as the stream comes in, so a call that fails, dies, hits a limit or is stopped keeps what it spent.
   When the final usage arrives, each model's stored sums become the final ones: the difference per model goes to the row its requests went to (the launch's row for its own model, a helper's row for the helper's model), so the rows add up to the CLI's numbers and nothing is counted twice.
   A launch that ends with no final usage keeps the figures of its lines, and its row says so (`usage_from`).
   A helper's requests are its own row and are not counted again in its parent.
   A backlog turn is tied to at least one task or epic from the moment its row opens, by what its events name, or to the first running task (else the first waiting one) marked general when they name none; its valid result adds what its actions name.
   A call's prompt and answer are not in its row: they are kept apart in `agent_exchange_texts` (one row per call that has a text, keyed by the call's id), written by the log's writer with the row.
   They are read only when a person opens a call (`GET /runs/:key/calls/:id/texts`) and when the door builds a refusal question; no sum or count over calls reads them, and the step view and the run history list a call without them.
   A visit holds every call of its attempt, pings aside, whatever passed their ids: when it is stored, the call rows of its attempt that no visit holds are linked to it.
   Its money, tokens and code-review report time are written on its step row once, in that write, from the call rows it holds, and the run's active time and peaks are written in the same write.
   The visit also records its effort, samples and outcome.
   A visit end also writes the peak memory and the average CPU of each kind of work it ran (the agent, a setup, a check command, a service) into that work's one kept row in `kept_needs`, keyed by repository, kind and name, which keeps its last 20 visits.
   A start reads the kept value, the peak that 9 of 10 of those visits stayed under or the starting value of its kind, from `KeptNeedsRepository`, which reads only the keys it does not hold in one query by the unique index and never reads `resource_samples` or `step_stats`.
   The held copy of a written key changes only after the visit end commits.
