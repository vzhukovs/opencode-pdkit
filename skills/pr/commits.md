# /pd:pr — Sliced or single: a slice with commits

**A slice with `commits`** (`pdkit slice show` lists them) is materialized
without `--subject`: it makes one commit per group, in order, under the
subjects the graph holds. Skip step 2 — squashing would undo the one thing the
commits are for, which is that a reviewer reads main, preload and renderer
apart. The pull request's title takes every scope the commits have, in their
order: `refactor(main,preload,renderer): <description>`. commitlint accepts the
comma-separated scope.
