# /pd:pr — Sliced or single: a slice that supersedes pull requests

**A slice that `supersedes` pull requests** (made by `pdkit slice join`) opens a
new one. Its body says in `What does this PR do?`, in one sentence, which pull
requests it replaces and why: "Replaces #A, #B and #C, which only worked
merged together." Closing those is `/pd:pr-sync`'s job, after this one is open.
