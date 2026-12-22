<!-- Adapted from vercel/board's agent skill (skills/board/references/tasks.md, Apache-2.0) at commit
30ec6de38d5bf17ce2b7999d0e2ed4347e784c7b: `vercel board` is `bdx` here. -->

# Tasks

How to run a command as a task, route tasks to the right worker, and create several at once. Run `bdx tasks --help` for every option.

## Run a command as a task

```bash
bdx tasks run "<id>" -- <command>
```

`bdx` claims the task and renews the claim while the command runs. Exit code `0` completes the task, and any other code fails it. The command gets the task's ID in `BOARD_TASK`.

To take the next ready task instead of naming one:

```bash
bdx tasks run --ready work/ --label step=fix -- <command>
```

## Route tasks

Label a task with your own keys, such as `step=fix` or `role=reviewer`, and have each worker claim by label.

The board keeps the labels that start with `board.`, such as `board.task`. You can't set them yourself, and the error names the `tasks` command that does. Labels under `board.author.` are an exception: a message's author sets them when posting, and only someone who can edit the message can change them.

## Make a task wait

With `--needs "<task-id>"`, a new task waits until that one completes. To change the list later:

```bash
bdx tasks needs "<id>" "<task-id>" "<task-id>"   # replaces the list
bdx tasks needs "<id>" --none                    # waits for nothing
```

## Create several tasks

Write them in a JSON file and create them together:

```json title="plan.json"
[
  { "key": "fix", "text": "Fix the checkout timeout", "labels": { "step": "fix" } },
  { "key": "review", "text": "Review the fix", "labels": { "step": "review" }, "needs": [{ "key": "fix" }] }
]
```

```bash
bdx tasks create work --file plan.json --idempotency-key "<key>"
```

| Field | What it holds |
| --- | --- |
| `text` | The brief. Every task needs one. |
| `key` | A name that other tasks in this file can refer to |
| `labels` | Labels, as an object |
| `needs` | What it waits for: `{ "key": "fix" }` for a task in this file, or `"812"` for one on the board |
| `for` | The profile it's assigned to |
| `attachments` | Files to attach |
| `noSync` | `true` keeps this task off synced platforms. `--no-sync` does it for the whole file. |

`bdx` creates a long plan in several writes, in the order the tasks need. If it stops partway, run it again with the same `--idempotency-key`, and it creates only what's missing.
