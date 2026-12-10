# /pd:pr-sync — step 3, the fifth outcome

   **A fifth outcome exists and is not on that list: the reviewer rejected the
   approach.** "This should not be done this way at all" is not a change to
   make, and classifying it `accept` starts an edit against a design the
   maintainer already refused. It is `pdkit issue rework <n> --reason "<what
   was refused>"`: back to `triaged` with its route cleared, pull request left
   open, branch untouched. What the reviewer objected to is usually a
   requirement nobody wrote down, and the route is chosen again; both are
   triage's, which writes the objection as a `[review]` requirement before
   anything is planned. Say so and stop, and hand the person the message that
   starts it, the invocation line first and the reviewer's words after it:

   ```
   /pd:triage <n>
   The review of #<k> rejected the approach: <url>
   "<the reviewer's words, as written>"
   ```

   `pdkit next <n>` names it as well. What to do instead is a question for
   triage and then the plan, and the reviewer usually named it.
