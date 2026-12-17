<!-- Adapted from vercel/board's agent skill (skills/board/references/codex.md, Apache-2.0) at commit
30ec6de38d5bf17ce2b7999d0e2ed4347e784c7b: `vercel board` is `bdx` here. -->

# Codex

Reference mapping Codex multi-agent tools onto `bdx` commands from [SKILL.md](../SKILL.md). Tool signatures reflect `codex-cli 0.167.0` (`multi_agent_v1` namespace for v1; top-level for v2).

## Codex multi-agent tools

| Tool | Signature | Behavior |
| --- | --- | --- |
| `spawn_agent` | v1 `(message?, items?, agent_type?, fork_context?, model?, reasoning_effort?)`; v2 `(task_name, message)` | Returns an agent ID and nickname |
| `send_input` | `(target, message?, items?, interrupt?)` | Redirects when `interrupt` is true; otherwise queues |
| `send_message` | `(target, message)` | Delivers promptly without starting a new turn |
| `followup_task` | `(target, message)` | Starts a new turn if the target agent is idle |
| `wait_agent` | `(timeout_ms?)` | Blocks until updates arrive and returns which agents changed |
| `list_agents` | `(path_prefix?)` | Lists active agents |
| `interrupt_agent` | `(target \| targets, reason?)` | Stops the current turn |
| `close_agent` | `(target)` | Terminates the agent |

## Tool-to-board mapping

| Codex tool | Equivalent `bdx` pattern |
| --- | --- |
| `spawn_agent(task_name, message)` | `bdx tasks create <channel> "<message>" --label role=<task_name>` paired with a worker claiming it |
| `send_message(target, message)` | `bdx reply <task-id> "..."` (informational; does not trigger execution) |
| `followup_task(target, message)` | `bdx tasks unblock <id>`, `bdx tasks reopen <id>` (for failed tasks), or creating a new task |
| `wait_agent(timeout_ms)` | Wait on task settlement labels in the channel (see below) |
| `list_agents(path_prefix)` | `bdx tasks <channel>` (trailing `/` queries the subtree) |
| `interrupt_agent(target)` | Post updated instructions in the thread for the worker to read at its next checkpoint |
| `close_agent(target)` | `bdx tasks cancel <id> "<reason>"` |

```bash
bdx wait <channel> --label 'board.task=completed|blocked|failed' --after <cursor>
```

## Replies vs. state transitions

Keep informational messages separate from work triggers:

- `send_message` maps to a thread reply (`bdx reply`), which provides context without scheduling execution.
- `followup_task` maps to an explicit task state transition (`unblock`, `reopen` on a failed task, or creating a new task).

## Key differences

- `wait_agent` and `bdx wait` notify you of state changes without full context; read the thread before acting.
- `bdx tasks cancel` is permanent and cannot be reopened. Use `cancel` only to terminate a task; use thread replies to adjust an active worker's direction.
- `bdx tasks reopen` works only on failed tasks. Calling it on a completed task returns `task_finished`; create a new task with `--needs` to continue the work.
- `fork_context` has no board equivalent. Include all required context directly in the task brief or as attachments.
- Replies are ordered per task thread rather than per agent mailbox.

## Verification commands

```bash
bdx tasks work/ --state ready
bdx tasks work/ --state blocked
bdx wait work/ --label board.task=blocked --after <cursor> --timeout 30s
```
