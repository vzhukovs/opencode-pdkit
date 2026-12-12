# `/pd:close <issue>` — the end of the cycle

[Specification](../README.md) › [4. Contracts](README.md) › `/pd:close`

`pdkit close --issue <n>` collects facts: what merged and when, how each
amendment ended up — its status read from the amendment file, which is what
`amendment approve` rewrites, and who decided it read from the journal, which is
the half the file does not keep — which drift and regression events the journal
recorded, which checks went red on the way. It proposes no lessons. What the
issue taught the plugin is [`/pd:retro`](retro.md)'s, which reads the whole
record; `close` suggests it before `--finish`, while the record is whole. One
place for lessons, not two.

Two mechanical steps: cleaning up the issue's working trees (`worktree remove`,
refusing on an unmerged branch), and **the transition to `merged` only on the
`prs.json` rollup**. An unclosed PR produces a refusal listing the numbers.

**A tree is removed by its path, and only in the worktrees root.** `--finish`
lists the issue's trees from git wherever they stand. Removed by its folder
name in the root, a tree outside the root that shared its name with one inside
had that one removed under its own line — the issue's tree or another issue's,
since the name was all the two shared. So each goes by the path git lists it
at, and its line names it. A tree outside the root, put there by hand or under
an earlier `worktrees.root`, is kept with its reason, as no removal ever
reached one; where git has two trees registered at one path, neither is
chosen. `not removed` is said only of a tree no longer registered when the
removal reached it.

**Deferrals still open are named, and do not block.** Closing is the last step,
so there is no later gate to catch them at — which reads as an argument for
refusing until the other half is weighed: a gate standing between a finished
issue and its terminal state is paid every time and earns its keep almost never,
and that is the reasoning `unverified` already settled. What keeps the promise is
not the gate but the journal: `pdkit defer list` still answers after the issue is
`merged`.

---

← [`/pd:resume`](resume.md) · [Contents](../README.md) · [`/pd:retro`](retro.md) →
