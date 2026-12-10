# DIAGNOSIS: DESKTOP-{{issue}}

- Outcome: {{outcome}}
- Recorded: {{recordedAt}}
- Facts: `diagnosis.json`; each loop's runs are pdkit's own captures, the run kept whole under `diagnosis/`
  <!-- Rendered by `pdkit diagnosis record` and `pdkit diagnosis waive` from
       diagnosis.json, which lib/diagnosis.js alone writes. The loop's counts
       are pdkit's: `pdkit diagnosis run` ran the command itself, in the repro
       tree, the way `validate attach --run` runs its command, and there is no
       input through which a count could be typed. The rest is the diagnosis's
       reading. /pd:plan reads it as fact — the cause, the seam, the loop — and
       does not derive it again.

       A section the outcome has nothing for says `—`. -->

## Symptom

<!-- In the reporter's words, quoted from the issue. A loop that goes red on
     something else is a loop for another bug, and the fix it leads to is the
     fix of that one. -->
{{reported}}

## Loop

<!-- The one command, how often it went red on the symptom out of how many
     runs, on which commit, and the lines of a red run that carry the symptom:
     only those lines. The loop reads credentials from the environment, and
     the run whole stays in its capture, under $PDKIT_HOME. -->
{{loop}}

## Minimized

<!-- The smallest scenario that still goes red. Every part of it is
     load-bearing: take any one away and the loop goes green. The first
     task's tests start from it where it fits. -->
{{minimized}}

## Hypotheses

<!-- Ranked, as the person settled them before any was tested, each
     falsifiable: "if X is the cause, changing Y makes it disappear". Tested
     one variable at a time. Status: confirmed, ruled-out, untested. -->
{{hypotheses}}

## Cause

<!-- The confirmed cause, and where it is. On a bug not reproduced there is
     none: the plan carries the likeliest hypothesis as one, and its pull
     request says the bug was not reproduced. -->
{{cause}}

## Seam

<!-- Whether a correct seam exists for the regression test: one where the
     test exercises the bug as it happens at the call site, not a shallower
     one that would pass with it unfixed. None is itself the finding, and
     the plan decides it — a refactor first, so that one exists. -->
{{seam}}

## Not reproduced

<!-- What was tried, and why the loop could not be built here: the
     platform, the hardware, the data. -->
{{notReproduced}}

## Draft comment to the reporter

<!-- For the person to edit and post in their own words, as upstream's
     policy on AI-assisted contributions asks; the plugin never posts.
     Specific questions, the most important first, short. -->
{{comment}}

## Waiver

<!-- The person's reason for planning this bug without a diagnosis, in their
     words. Journaled, as every waiver is. -->
{{waiver}}
