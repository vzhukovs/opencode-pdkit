# /pd:exec — A round of fixes

`pdkit next` sends the issue back here when a later phase found something in
the code, because no later phase changes it:

- from `validated`, when `/pd:audit` reported upstream's review of the branch
  open, or the person decided an auditor's finding is fixed in the code:
  `pdkit self-review show --issue <n> --whole` lists the first, `audit.md`
  holds the second; or when the validation of the tree the branch stands on
  failed: `validation.md` lists the steps that failed, and each step's run,
  `validation/V<k>.md`, is the finding an implementer is briefed with;
- from `slices-approved` or `preflight-green`, when `/pd:pr` stopped because
  the review of a pull request found something in its code:
  `pdkit self-review show --issue <n> [--slice <i>]` lists it.

`show` marks the nits the round takes with the open findings `[ours, under a
rule]`, as `record` listed them apart. Show the person the list first. Then
each finding as in step 5 of the review of the branch above: the task that
owns its file, an implementer briefed with the finding, the receipt, the grep,
the commit — and a finding whose fix would change what the plan decided is a
stop report, as there. An auditor's finding answered `a plan change` takes the
amendment above instead. The state does not move: the issue stays where the
finding sent it back from.

Then the review again, on the new commit:

- **Before the cut** (`validated`): the review of the branch above, until
  it leaves nothing open. Then `/pd:validate <n>` runs again on the fixed
  tree, and `/pd:audit <n>` reads the branch after it, each in a new session:
  the validation on record stands for the tree before the fix, and
  `pdkit state <n> --to audited` refuses another tree. `pdkit next <n>` names
  them in that order.
- **After the cut**: each slice the fixes touched is verified again,
  `pdkit slice verify --issue <n> --slice <i>`, and `/pd:pr <n> <i>` runs
  from its first step, which cuts the slice's branch again from the fixed
  work and reviews the pull request on it.
