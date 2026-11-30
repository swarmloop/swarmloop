# What a person sees

Part of the [swarmloop architecture](../ARCHITECTURE.md); its rules in Part 1 apply.

**Target.** Rule 17. The dashboard reads the run's own state live over the websocket. Its screens:
- **Overview:** now, what needs you, done lately, numbers;
- **Runs:** epics grouped with their tasks, under the tabs Active, Done, All and Planned; a planned run shows only under Planned and in no count;
- **Run page:** `Brief` in its header, and the flow board by phase, the conversation with the planner, the history of visits, documents and logs; the reference images, the plan's mockups and each round's screenshots as thumbnails next to the step that made them, and the run's attachments, each opening full size;
- **Backlogs:** one table per backlog, grouped by milestone (active, queued, proposed, accepted folded, then `Backlog items`); a task is a row with its order, state, dependencies, cost and time, and opens to its subtasks or, when it has not split, to its description and editor; tasks and milestones are put in order by dragging, with mouse, touch or keyboard;
- **Planner panel:** the backlog's chat and events, opened from the `Planner` button in the header on every screen, on one conversation; a task's or a run's page adds that task to the message as a chip; the chat shows a turn at work and where each of the person's messages stands;
- **Stats, Settings, Connections:** Settings' Server section is read only; its groups, order and descriptions are those of `defaults.env`, read once through `DefaultsLayout`.

**Brief.** Every run page, planned, running or finished, has `Brief` in its header. It opens in the right panel, as markdown at reading width: the prompt the run started with (the task's description while it is planned) and, under it, the instructions a person added later with their time and author. `Edit` and the planner's change of the description, shown as a diff with `Keep` and `Undo` (the text it replaced and the text it wrote, both recorded with the change; a later change of the description by a person replaces it, so a diff and Undo never cover text the planner did not write), exist only while the run is planned; once it has started the brief is read only. The server gives the page the brief, `Depends on` and `Needed by` chips (`dependsOn`, `neededBy` of the flow view) from the run's own record and its dependency rows.

**Planned runs.** A backlog task that has not started is a run in `waiting` with the reason `NOT_STARTED`. Its page is the run page: the same header, board of steps and conversation, with `Waiting to start` and what it waits for, and the chips that link to the runs it depends on and the runs that need it. It offers no person action: no Replay or Stop, and a replay command on it is refused with a 409; only the backlog scheduler starts it, and Delete and Skip stay the task's own actions.

**Phones.** Below 900 px these screens use the layout of the shell: the board shows a task as a two-line card (also on a wide screen when a panel is open and the board's own column is narrower than a row, so no page scrolls sideways), the `Planner` and `Brief` panels are full-screen sheets closed by the back gesture, and every touch target is at least 40 px.

**Files.** One route serves every picture and attachment: `GET /files/<owner>/<folder>/<name>`, behind the same login as every route, from the owner's `attachments` or `images` folder under the run's agent state, and nothing outside that folder. Raster images are shown in the page; every other file is a download. `GET /runs/<key>/files` lists a run's pictures and attachments. The files of a message in the plan and backlog chats open through the same route, and the merge request links the run's pictures in a short Screens section. They are removed with the run's agent state, so `RETAIN_DONE_DAYS` removes them with the run's other files.

The text is plain words for a person: no raw JSON and no internal ids. A cut text says how much is left out and where the whole is.
