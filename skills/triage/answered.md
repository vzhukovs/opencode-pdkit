# /pd:triage — 5b. When the answer turns out not to be a diff

Some issues are real, reproducible, and not ours to fix in code: the cause sits
in a dependency, in the host, or across a version boundary the product only
drives. The deliverable is then a reproduction, a way to tell this problem from
the ones it resembles, and a workaround — published as a comment.

The machine has a state for it, and it is guarded by the same rule as PASS:

```
pdkit validate attach --issue <n> --title "<what this step shows>" --run "<command>"
pdkit findings new --issue <n> --values <file.json>
pdkit state <n> --to answered --reason "<what the answer is>"
```

The move is made from where the issue stands — `new` when triage finds the
answer itself, `triaged` after `/pd:diagnose` or when triage runs again — and
not after a move to `triaged`, which would record a route nobody chose.

Three things this route asks that are easy to skip:

1. **Run the workaround, do not reason it out.** `answered` is refused while
   nothing is captured, and that refusal is the point: a workaround nobody
   executed is a suggestion, and a suggestion posted in the voice of a finding
   costs the reporter their evening.
2. **Give them a detector.** One command whose output separates this problem
   from its look-alikes. Without it, every reader with a similar symptom runs
   the workaround and half of them are fixing something else.
3. **Answer the product question.** An environmental cause is a reason not to
   change this repository — not a reason for the repository to say nothing. If
   the client and the machine run different versions and Podman Desktop shows
   both without a word, name that, and whether it should be its own issue.

`answered` is **not** the end. It means the findings are out and the reporter
has not spoken; from there the issue is `resolved` when someone confirms, or
`abandoned` if it goes quiet — the person's move, with its reason:
`pdkit state <n> --to abandoned --reason "<why>"`. If the answer implied
product work, that work is new scope: this command takes the issue back to
`triaged` for it, settling its requirements and route, and the move is from
`answered` with `--route` and `--reason`; only an issue whose R-IDs a triage
before the answer allocated goes straight back to `planned`. Closing it on our
own say-so would make the plugin the judge of whether someone else's problem
went away.
