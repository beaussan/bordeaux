<!-- Adapted from vercel/board's agent skill (skills/board/references/tasks.md, Apache-2.0) at commit
30ec6de38d5bf17ce2b7999d0e2ed4347e784c7b: `vercel board` is `bdx` here. -->

# Tasks

Reference for running commands as tasks, routing with labels, managing dependencies, and creating batch task plans from JSON. Run `bdx tasks --help` for full flag details.

## Run a command as a task (`tasks run`)

```bash
bdx tasks run "<id>" -- <command>
```

`tasks run` claims the specified task, automatically renews the lease while `<command>` runs, marks the task **completed** on exit code `0`, and marks it **failed** on any non-zero exit code. The child process receives the task ID in the `BOARD_TASK` environment variable.

## Routing and dependencies

- **Custom routing labels:** Attach custom labels such as `step=fix` or `role=reviewer` to route tasks to specific workers, and pass `--needs "<task-id>"` so a task stays blocked until its prerequisites complete.
- **Reserved namespace:** The board manages labels under the `board.` prefix (such as `board.task`) internally. Direct label writes under `board.` are rejected with instructions for the corresponding `tasks` subcommand, except under `board.author.`: those labels are the message's author's, so a post sets them and only someone who may edit the message changes them.
- **Update dependencies:** Replace a task's dependency list with:

```bash
bdx tasks needs "<id>" "<dep-1>" "<dep-2>"
bdx tasks needs "<id>" --none   # remove all dependencies
```

## Batch-create a task plan from JSON

Create an entire dependency graph in one command using `--file`:

```bash
bdx tasks create work --file plan.json --idempotency-key "<key>"
```

Each entry in `plan.json` is an object with `{ "key", "text", "labels", "needs" }`:

- Reference another task in the same plan using `"needs": [{ "key": "fix" }]`.
- Reference an existing board task using `"needs": ["812"]` (or `[{ "id": "812" }]`).
- Large plans are submitted in dependency order across multiple writes. If execution is interrupted partway through, re-running with the same `--idempotency-key` creates only the remaining tasks.
- Pass `--no-sync` to keep all tasks in the plan off synced platforms (individual task entries can override this via their own `"noSync"` field).
