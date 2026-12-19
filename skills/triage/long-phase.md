# /pd:triage — When the phase runs long

`budget.turns.triage` is the ceiling for this phase, in turns. It is rough, and
it has to be: you cannot count your own turns precisely, and nothing in the
plugin counts them for you. Well past it, stop rather than finish — say what is
settled and what is not, and ask for a restart. Whatever you would have carried
over goes into the first message of the new triage, below the issue number,
where section 0a puts it into `## Prior context` verbatim — each question the
person has already answered among it, with the answer. There it is the
person's own word, and the new triage does not ask it again. A tool's block
that came with this triage goes last, as it came, its `--- from <tool> ---`
line first: what of it the person has not answered is still nobody's word.
