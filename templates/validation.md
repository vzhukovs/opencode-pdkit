# VALIDATION: DESKTOP-{{issue}}

- Outcome: {{outcome}}
- Steps: {{stepCount}} ({{withEvidence}} with an artefact)
- e2e: {{e2e}}
- Validated: {{validatedAt}}
- Ran on: {{ranOn}}
  <!-- Rendered from validation.json. The Evidence column is written by
       `pdkit validate attach` and `pdkit validate run` from what was actually
       captured; there is no parameter that sets a step to PASS. What the
       outcome promises is an attached artefact, not that what appeared on
       screen was correct — that judgment stays with a human. The tree is the
       one the issue's branch stood on when `pdkit validate finish` ran, read
       by the command: a squash keeps it, and a fix after the validation makes
       another, which the validation runs again on before the audit. Each step
       and each run keeps the tree it was measured on, and a finish stands on
       what ran on its own: the codified e2e green there, its run and its
       series, and from validated with no spec, a step with an artefact. -->

## Steps

| # | R-ID | What was checked | Expected | Observed | Evidence | Status |
|---|------|------------------|----------|----------|----------|--------|
{{steps}}

## Not verified
<!-- Every step above without an artefact, and why. This section is not
     paperwork: `validation-evidence` in preflight refuses a PR whose body does
     not carry these lines into `Notes for reviewers`. Silence about what was
     not checked reads exactly like a check that passed. -->
{{gaps}}

## Set aside
<!-- Steps superseded by a later one, with the reason. A step is set aside when
     what it measured was the environment rather than the change — an
     application already holding a lock, a port in use — and it is never
     removed: the run stays, the reason stays, and the step that replaced it is
     named. `pdkit validate supersede <Vk> --by <Vn> --reason "<what happened>"`
     is the only thing that writes here. -->
{{superseded}}

## Carried over
<!-- The steps the latest finish counted that were measured on another tree
     than the one it ran on, each with the tree it was measured on. A change
     need not touch every scenario, so such a step is carried over rather than
     refused; whether it still describes the code is the validation's to
     judge, and this list is what that judgment rests on. A step attached
     where no tree was read is carried over from none. The tree is the one
     checked out when the step was attached: which build an artefact shows is
     not something the record can say. -->
{{carried}}

## e2e candidate
<!-- The test the manual scenario was codified into, and the consecutive runs
     it survived, each with the tree it ran on. A checklist is verified once,
     by one person, today; a test is verified by CI on every pull request that
     follows. A finish counts the runs on its own tree. -->
{{e2eDetail}}

## Finished
<!-- Each `pdkit validate finish`, its outcome, the tree it ran on, the steps
     attached for it, and those it carried over from another tree. A run on a
     new tree keeps the steps of the trees before it: which of them still
     describe the code is the validation's to judge, and what each run
     attached is what it showed of its own tree. -->
{{finishes}}
