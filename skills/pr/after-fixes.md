# /pd:pr — Sliced or single: after a round of fixes

**After a round of fixes in `/pd:exec`**, the fixes are on the slice's branch.
The cut on record is a commit of the working branch, which stayed at the cut,
so it does not hold them. Step 1's `materialize` refuses that branch, and its
refusal is the way on, not something to route around. It lists each file with
the commit that last changed it, and names the graph cut again where the fixes
are: from the slice's branch, or with several slices from the working branch
once they are brought into it. Then `--force` rebuilds the slice's commit, or
one per group, with the fixes in it.

A rebuild from the cut on record alone would drop the fixes, and it is
refused. A rebuild that does not apply on the base as it is today leaves the
branch as it was and names the files. Rebase the branch onto the base first,
each conflict resolved as `/pd:resume` resolves one, then cut and rebuild
again.
