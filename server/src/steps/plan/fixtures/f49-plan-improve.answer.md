I restored repo-rules.

```json
{
  "summary": ["restored repo-rules"],
  "change": { "type": "feat", "scope": "plan", "subject": "Name the rule files" },
  "contract": [
    {
      "id": "rule-files",
      "text": "rule files are named by the runtime adapter; no task names a project",
      "owner": "runtime-rule-files"
    }
  ],
  "tasks": [
    {
      "id": "runtime-rule-files",
      "title": "Name the rule files per runtime",
      "change": { "type": "feat", "subject": "Name the rule files" },
      "depends": [],
      "files": ["server/src/integrations/agent-runtime/agent-runtime.ts"],
      "proof": "agent-runtime.spec.ts \"names the rule files\"",
      "description": "Each adapter says which rule files its CLI reads:\n- claude reads CLAUDE.md\n- cursor reads AGENTS.md"
    },
    {
      "id": "prompt-rules",
      "title": "Put the rules in the prompts",
      "change": { "type": "feat", "subject": "Name the rule files" },
      "depends": ["runtime-rule-files"],
      "files": ["server/src/steps/shared/skill-prompt.ts"],
      "proof": "skill-prompt.spec.ts \"names the rule files\"",
      "description": "Add the rule files to every agent prompt. The block reads:\n- one line per file"
    },
    {
      "id": "plan-skills",
      "title": "Teach the plan skill the rules",
      "change": { "type": "feat", "subject": "Name the rule files" },
      "depends": ["prompt-rules"],
      "files": ["skills/plan/SKILL.md"],
      "proof": "skill-prompt.spec.ts \"plan skill\"",
      "description": "In skills/plan/SKILL.md, add one generic paragraph that names no project, file or tool:\nthe plan keeps to the rules of the project."
    },
    {
      "id": "repo-rules",
      "title": "Add the repository rules",
      "change": { "type": "feat", "subject": "Name the rule files" },
      "depends": ["plan-skills"],
      "files": ["AGENTS.md", "README.md"],
      "proof": "check-structure.mjs",
      "description": "Add AGENTS.md with its structure rule. I restored this task:\n- one rule per line"
    }
  ]
}
```
