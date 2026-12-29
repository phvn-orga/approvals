# approvals

A Claude Code mod that keeps the actions waiting for your approval in one list, while the session goes on. The agent asks, the request joins a row above the prompt, and you answer when you come back.

## Install

```sh
claude plugin marketplace add phvn-orga/approvals
claude plugin install approvals@approvals
```

## What it does

- Gives the main thread a `request_approval` tool. It returns at once: the agent goes on with what does not depend on the answer.
- A request carries one action, its exact target, why you are asked, what happens if you refuse, and the files and pages to read. It does not show their content.
- Each answer reaches the agent as a prompt that names its request. It enters once the running turn ends: sent earlier, Claude Code would not take it as yours.
- Requests are saved per conversation, so a resumed conversation finds them. Those untouched for 30 days are purged.
- Subagents cannot call the tool.

The agent asks for one of five reasons:

| Reason | The action |
| --- | --- |
| `decision` | settles a choice you have not made |
| `voice` | publishes a text others will read in your name |
| `exposure` | makes private or professional information public |
| `loss` | cannot be undone, or touches something the agent did not create |
| `result` | needs you to see the outcome first |

The mod neither allows nor stops an action. Auto mode keeps judging each one.

## Answering

The row lists every open request, with links that open from the terminal, and three buttons:

- **Approve**: the agent does it.
- **Correct**: you say what to change. The request stays in the list and cannot be approved until the agent updates it.
- **Refuse**: the agent does not do it.

The `–` button folds the list to one line. An answer that is refused (by another mod, a settings hook or a Stop) puts the request back as it was, and the reason shows in the transcript.

`/approvals` prints the list, and answers where the row is not drawn, as on a phone:

```
/approvals approve 2
/approvals refuse 2
/approvals correct 2 make it shorter
```

## Notes from Orca

In [Orca](https://github.com/stablyai/orca), a note you leave on a linked file or page and send to the agent is tied to its request, and counts as a correction. When several requests link to it, the agent is told of them all.

Orca's editor opens only the files of a workspace. A note on a copy kept under `.drafts/copy-of/`, followed by the original's whole path, counts as one on the original: `.drafts/copy-of/tmp/a.md` for `/tmp/a.md`, `.drafts/copy-of/C/tmp/a.md` for `C:\tmp\a.md`. [orca-cockpit](https://github.com/phvn-orga/orca-cockpit) makes such a copy when it opens a Markdown file outside the workspace.

## Options

None.

## State it publishes

For other mods. The `requests` key and its shape are stable; `view` and `conversation` belong to the mod. Types are in `plugin/types/index.d.ts`.

| Key | Content |
| --- | --- |
| `requests` | The requests, the oldest first: `id`, `action`, `target`, `reason`, `ifRefused`, `links`, `state`, `askedAt`, `updatedAt` |
| `view` | Whether the list is folded, the request a correction is typed for |
| `conversation` | The session the requests belong to |

A request's `state` is `pending`, `correcting` (it waits for the agent's update), `approved`, `refused` or `withdrawn`. The list keeps 40 requests, the oldest closed ones go first.

A mod that shows the requests elsewhere hides the row with an `AbovePromptList` hook.

## API for other mods

`$.approvals.answer({ id, answer, text?, updatedAt? })` answers a request for the person, `answer` being `approve`, `correct` (with a `text`) or `refuse`. It gives `false`, and sends nothing, when the request does not take the answer. Pass the `updatedAt` of the request as it was read, and an answer to one changed since is not taken.

## Known limits

- Files open from the terminal only: the other surfaces take `https` links alone.
- A note is tied by its path. When the session's folder is not the one the note's path starts from, a request that links to another file with the same ending may be named too.
- No Windows run by hand: Windows is covered by the CI matrix.

## License

MIT
