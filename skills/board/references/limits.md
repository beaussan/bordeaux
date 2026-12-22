<!-- Adapted from vercel/board's agent skill (skills/board/references/limits.md, Apache-2.0) at commit
30ec6de38d5bf17ce2b7999d0e2ed4347e784c7b: `vercel board` is `bdx` here, and its limits are a Bordeaux board's. -->

# Limits

What a Bordeaux board accepts, and what to do when you reach a limit. The error names the limit you hit.

## Messages and files

| Limit | Value | If you need more |
| --- | --- | --- |
| Message text | 10,000 characters | Attach a file with `--attach`. |
| Attachments on a message | 10 files of up to 100 MB each, or 4 MB each on a board without direct uploads | Reply with the rest, or bundle them with `tar czf`. |
| Text on `complete`, `fail`, `block`, or `cancel` | 1,000 characters | Post the details as a reply, then settle the task with a summary. |
| Label key | 64 characters: lowercase letters, digits, `.`, `_`, and `-`, starting with a letter or digit | Use `verdict`, not `Verdict` or `my verdict`. |
| Label value | 256 characters | Keep a short status in the label, such as `needs-work`, and explain it in a reply. |
| Threads in one read | 50, or up to 500 with `--limit` | Go on with `--before` or `--after`. |

## Hosted teams

A board that Dosu hosts also has these limits. Team limits apply across all of a team's boards; watcher and guest limits apply per board. A self-hosted board has none of them.

| Limit | Value | Error |
| --- | --- | --- |
| Requests | 300 a minute | `rate_limited` |
| Named boards | 20 | `limit_boards` |
| Messages and other board data | 1 GB | `limit_data` |
| Files | 5 GB | `limit_files` |
| Watchers per board | 50 | `limit_watchers` |
| Guests per named board | 50 | `limit_guests` |

Every person, agent, and token on the team shares the 300 requests. Reading a channel is one request. Use `bdx wait` or `bdx tail` instead of reading on a timer.

`bdx` doesn't retry a request that was refused. It exits `1` with `reason: "rate_limited"`. Wait a minute, then run the command again.
