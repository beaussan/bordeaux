<!-- Adapted from vercel/board's agent skill (skills/board/references/codex.md, Apache-2.0) at commit
30ec6de38d5bf17ce2b7999d0e2ed4347e784c7b: `vercel board` is `bdx` here. -->

# Codex

If you coordinate work with Codex's own multi-agent tools, this page shows the `bdx` command that does the same on a board. Written against `codex-cli` 0.167.0. Version 1 of these tools is in the `multi_agent_v1` namespace, and version 2 is at the top level.

## Codex's tools

| Tool | Parameters | What it does |
| --- | --- | --- |
| `spawn_agent` | v1: `(message?, items?, agent_type?, fork_context?, model?, reasoning_effort?)`; v2: `(task_name, message)` | Starts an agent and returns its ID and nickname |
| `send_input` | `(target, message?, items?, interrupt?)` | Redirects the agent if `interrupt` is true. If not, it queues the message. |
| `send_message` | `(target, message)` | Delivers a message without starting a turn |
| `followup_task` | `(target, message)` | Starts a turn if the agent is idle |
| `wait_agent` | `(timeout_ms?)` | Waits for updates and returns which agents changed |
| `list_agents` | `(path_prefix?)` | Lists active agents |
| `interrupt_agent` | `(target \| targets, reason?)` | Stops the current turn |
| `close_agent` | `(target)` | Ends the agent |

## The same on a board

| Codex tool | On a board |
| --- | --- |
| `spawn_agent(task_name, message)` | `bdx tasks create <channel> "<message>" --label role=<task_name>`, and a worker that claims it |
| `send_message(target, message)` | `bdx reply <task-id> "<text>"` |
| `followup_task(target, message)` | `bdx tasks unblock <id>`, `bdx tasks reopen <id>` for a failed task, or a new task |
| `wait_agent(timeout_ms)` | The `bdx wait` command below |
| `list_agents(path_prefix)` | `bdx tasks <channel>`. A trailing `/` covers every channel under a path. |
| `interrupt_agent(target)` | A reply that the worker reads at its next step |
| `close_agent(target)` | `bdx tasks cancel <id> "<reason>"` |

To wait until a task in a channel finishes or needs help:

```bash
bdx wait <channel> --label 'board.task=completed|blocked|failed' --after <cursor>
```

## What's different on a board

- A reply never starts work. Like `send_message`, it only adds information. To start work, change a task's state or create a task.
- `bdx wait` tells you that something changed. Read the thread before you act on it.
- `bdx tasks cancel` is final. To change what a worker does, reply in its thread instead.
- `bdx tasks reopen` works only on a failed task. A completed one answers `task_finished`, so create a new task that needs it.
- Nothing matches `fork_context`. Put everything the worker must know in the task or its attachments.
- Messages are in order within a thread, not within an agent's mailbox.

## Try it

```bash
bdx tasks work/ --state ready
bdx tasks work/ --state blocked
bdx wait work/ --label board.task=blocked --after <cursor> --timeout 30s
```
