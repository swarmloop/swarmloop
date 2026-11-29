# Documents, gates and generations

Part of the [swarmloop architecture](../ARCHITECTURE.md); its rules in Part 1 apply.

**Target.** A step declares the document kinds it reads (`inputs`, or `late` inputs read when needed) and the kinds it writes (`outputs`). It can write only what it declares. Each kind has one codec: the schema of the result block, or a legacy text reader for old runs. Gates follow rule 4: a review or a CI result whose generation or files differ makes the run go through review again before anything is published.
