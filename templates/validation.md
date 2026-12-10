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
       another, which the validation runs again on before the audit. -->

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

## e2e candidate
<!-- The test the manual scenario was codified into, and the consecutive runs
     it survived. A checklist is verified once, by one person, today; a test is
     verified by CI on every pull request that follows. -->
{{e2eDetail}}

## Finished
<!-- Each `pdkit validate finish`, its outcome, the tree it ran on, and the
     steps attached for it. A run on a new tree keeps the steps of the trees
     before it: which of them still describe the code is the validation's to
     judge, and what each run attached is what it showed of its own tree. -->
{{finishes}}
