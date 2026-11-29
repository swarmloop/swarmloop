# What a person sees

Part of the [swarmloop architecture](../ARCHITECTURE.md); its rules in Part 1 apply.

**Target.** Rule 17. The dashboard reads the run's own state live over the websocket. Its screens:
- **Overview:** now, what needs you, done lately, numbers;
- **Runs:** epics grouped with their tasks;
- **Run page:** the flow board by phase, the conversation with the planner, the history of visits, documents and logs;
- **Backlogs:** board, chat, progress; the chat shows a turn at work and where each of the person's messages stands;
- **Stats, Settings, Connections:** Settings' Server section is read only; its groups, order and descriptions are those of `defaults.env`, read once through `DefaultsLayout`.

The text is plain words for a person: no raw JSON and no internal ids. A cut text says how much is left out and where the whole is.
