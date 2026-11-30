# What a person sees

Part of the [swarmloop architecture](../ARCHITECTURE.md); its rules in Part 1 apply.

**Target.** Rule 17. The dashboard reads the run's own state live over the websocket. Its screens:
- **Overview:** now, what needs you, done lately, numbers;
- **Runs:** epics grouped with their tasks;
- **Run page:** the flow board by phase, the conversation with the planner, the history of visits, documents and logs; the reference images, the plan's mockups and each round's screenshots as thumbnails next to the step that made them, and the run's attachments, each opening full size;
- **Backlogs:** board, chat, progress; the chat shows a turn at work and where each of the person's messages stands;
- **Stats, Settings, Connections:** Settings' Server section is read only; its groups, order and descriptions are those of `defaults.env`, read once through `DefaultsLayout`.

**Files.** One route serves every picture and attachment: `GET /files/<owner>/<folder>/<name>`, behind the same login as every route, from the owner's `attachments` or `images` folder under the run's agent state, and nothing outside that folder. Raster images are shown in the page; every other file is a download. `GET /runs/<key>/files` lists a run's pictures and attachments. The files of a message in the plan and backlog chats open through the same route, and the merge request links the run's pictures in a short Screens section. They are removed with the run's agent state, so `RETAIN_DONE_DAYS` removes them with the run's other files.

The text is plain words for a person: no raw JSON and no internal ids. A cut text says how much is left out and where the whole is.
