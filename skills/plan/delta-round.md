# /pd:plan — 4. The critic's round: a delta round

- **Delta** when `base.round` equals `lastRound` — the plan the last round
  read was kept: one critic, with `pdkit plan brief <n> --mode delta`. Its
  brief carries the diff, the last round's decisions, and each changed task
  with its neighbors: its `After` both ways and the frozen interfaces it
  shares. A task added since is a changed task, read whole; the neighbors of
  a removed one are the tasks that waited on it; a changed slice hypothesis,
  or an interface entry no task is in, is a changed part of the plan.

A second round is there for the first round's A items and what applying them
changed. A repeat round reviewed whole costs about what the first did, and
most of what it reads it read last time; a full round where a delta is
possible is the person's call, not yours.
