# /pd:pr — Sliced or single: after a round of fixes

**After a round of fixes in `/pd:exec`**, the fixes are on the slice's branch.
The cut on record is a commit of the working branch, which stayed at the cut,
so it does not hold them. Step 1's `materialize` refuses that branch, and its
refusal is the way on, not something to route around. It lists each file with
the commit that last changed it, and names the graph cut again from the slice
branches, then the rebuild:

```
pdkit slice re-cut --issue <n> --slice <i>
pdkit slice materialize --issue <n> --slice <i> --subject "<…>" --force
```

The re-cut keeps the slices, the pull requests and the deviation the person
approved, and moves no state. With several slices it lays the branch's files
over the working branch, with a commit there. Then `--force` rebuilds the
slice's commit, or one per group without `--subject`, with the fixes in it.

A rebuild from the cut on record alone would drop the fixes, and it is
refused. A rebuild is made where the branch stands, on the commit it forked
from: it reshapes the branch and rebases nothing. Moving the slice onto a
newer base is `/pd:resume`'s job, not this phase's.
