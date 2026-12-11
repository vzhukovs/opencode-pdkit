# 11a. Upstream asks you to join open pull requests

[Workflows](README.md) › Part III — Living with an open pull request · [Sessions and models](#sessions-and-models)

The other direction. An issue went out as three pull requests that only worked
merged together, and the review said: one pull request, three commits.

```
pdkit checkpoint 12345 --phase slice
pdkit slice join --issue 12345 --slices 1,2,3     one slice, a commit per old one
pdkit state 12345 --to sliced --reason "review asked for one PR with a commit per layer"
pdkit slice verify --issue 12345 --all
pdkit slice verify --issue 12345 --slice 1 --commits     each commit typechecked, for information
pdkit slice render --issue 12345                                  [you approve]
/pd:pr 12345                                       a new pull request    [you confirm]
pdkit pr supersede 12346 --by <new> --body close.md      what would be posted
pdkit gate open --issue 12345 --pr 12346 --kind reply                [you confirm]
pdkit pr supersede 12346 --by <new> --body close.md --confirm
```

The commits keep the subjects the old pull requests were published with.
`join` refuses a slice branch that review moved away from the working branch,
because the join is cut from the working branch. It names
`pdkit slice re-cut --issue 12345 --all`, which lays each slice's files from
its branch over the working branch, then the join again, reading the working
branch with `--ref`. In `sliced`, where the re-cut does not run, it prints the
`git checkout` that brings the change back by hand instead. Each old pull
request is closed only after the new one exists, with a comment that points at
it.

## Sessions and models

Where each step runs and on which model — the columns are explained in
[Which session, which model](reference/sessions.md#which-session-which-model).

What you type, session by session — `/clear` starts the next one:

```
/clear
/pd:slice 12345                     checkpoint, join, verify, render
pdkit state 12345 --to slices-approved   your approval

/clear
/pd:pr 12345                        the new pull request
pdkit pr supersede 12346 --by <new> --body close.md
```

| Step | Session | Default model | Subagents |
|---|---|---|---|
| `checkpoint` … `slice render` | **new** · issue tree running `/pd:slice 12345`, or **terminal** | `opus#high` | `pd-slicer` · `opus#high` |
| `/pd:pr 12345` | **new** · issue tree | `sonnet#medium` | — |
| `pdkit pr supersede`, `pdkit gate open --kind reply` | **terminal** | — | — |

---

**The design** — [`/pd:slice`](../specification/04-contracts/slice.md), [1 · The `re-cut` edge](../specification/01-domain-model.md#the-re-cut-edge)

← [11 · Upstream asks you to split an open pull request](11-split-open-pr.md) · [Contents](README.md) · [12 · Work that predates the plugin](12-predates-the-plugin.md) →
