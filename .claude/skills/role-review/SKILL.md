---
name: role-review
description: Review Tellwind through reviewer roles (sailor, ux, security, qa, maintainer, self-hoster, visitor, marketing) — starts a simulator-only review server when needed, runs the role agents from .claude/agents/, writes reports to reviews/<date>/ and a merged summary. Use when the owner asks for a role review, "/role-review", or a review "as a sailor / designer / security officer / …".
---

# /role-review [roles…] [focus]

Examples: `/role-review security` · `/role-review sailor ux "release 0.15.1"` ·
`/role-review all` · `/role-review visitor "share pages"`.

| Role word | Agent (`.claude/agents/`) | Letter | Needs the review server |
|---|---|---|---|
| sailor | `sailor` | S | yes |
| ux | `ux-designer` | U | yes |
| security | `security-officer` | X | optional (curl to confirm) |
| qa | `quality-engineer` | Q | no |
| maintainer | `maintainer` | C | no |
| self-hoster | `self-hoster` | H | yes |
| visitor | `share-visitor` | V | yes |
| marketing | `marketing` | M | yes (first-run path) |

## 1. Roles and focus
- Roles: the words given; `all` = every role (meant before a release). The maintainer is costly (it reads
  much of the code): run it before a release or every few releases, not with every review.
- **Cost guard**: no roles and no focus given → look at `git diff --stat $(git describe --tags --abbrev=0)..HEAD`,
  propose the roles that fit those changes (e.g. `server/src/shares/` → security + visitor; CSS and
  components → ux; deployment files and README → self-hoster + marketing; `web/src/settings/`, setup and phone or plugin
  connection → sailor, which checks the owner's set-up) and ask the owner before
  starting. Say that each role is a separate agent run.
- Focus: the quoted text, if any. A release (`release 0.15.1`, `since v0.15.0`) becomes
  "the changes in `git diff v0.15.0..HEAD` (or the tag before it) and the features they touch".
- **Only what changed**: a focus on a release or a diff limits the browser roles to the pages it touches, and `all` or no
  focus means every page. `node .claude/review-scope.mjs v0.15.0` lists them (from the imports, texts, styles and server folders):
  `full` = the page itself changed, `glance` = only shared parts or the server behind it did, one look on the phone.
  Read the list: move a page from `glance` to `full` when the diff says its look or its numbers change, and name it in the prompts.
- Date: today, `YYYY-MM-DD`. Reports go to `reviews/<date>/` (gitignored); create the folder.

## 2. Review server (only if a selected role needs it)
1. Check `npm run db:up` has a database (`docker compose -f docker-compose.dev.yml ps db`); start it if not.
2. Build when `web/dist` is missing or older than the newest file in `web/src` (`npm run build -w web`).
3. Start `npm run review:env` **in the background** (Bash `run_in_background`), wait for `READY` in its
   output (about a minute: it uploads a week, a day trip and starts sailing live), then read the
   address, login and share links from the lines above `READY`. The sailor runs against
   `--state home` (moored at the home berth, online) and `--state offline` (nothing sent since yesterday
   evening: offline at once, no waiting) instead, two servers at the same time, both addresses in its
   prompt; add `under way` to the sailor's focus for the default state, as a run of its own.
   A second server beside the first needs `--port 3501`, `3502` … (each has a database of its own).
4. It keeps the Demo Boat sailing until stopped; keep it running until the last browser role is done.

5. **The standard walk** (when ux, sailor or visitor runs), once the server is `READY` and before those roles start:
   `REVIEW_DIR=review-screenshots/<date>-walk node .claude/review-walk.mjs` in the background, with `--since <tag>` when the focus
   is a release or a diff, or `--pages dash,route` for named pages. It takes the screenshots of every page in scope in all
   sizes and themes and measures stability, wrapping and touch targets, and saves nothing on the server. For the sailor's two servers walk only
   what differs: `REVIEW_URL=… --pages dash,share-live --tag home` (and `--tag offline`), one after the other, not at once.
   Read `walk.md`: a page under "New pages this walk does not know yet" or a part that stopped is told to the roles, so they
   look at it themselves. Code-only roles start without waiting for the walk.

## 3. Run the agents
Prompt for each agent (Agent tool, `subagent_type` = the agent's name):

> Role review of Tellwind on <date>. Focus: <focus or "whole app">. Version: <server/package.json>.
> Read `.claude/review-rules.md` first. Write your report to `reviews/<date>/<agent name>.md`.
> Screenshots: copy each one to `review-screenshots/<date>-<agent name>/` as the rules say, link them in the report.
> [Browser roles:] Review server: <address>, login <user> / <password>. Share links: live <…>,
> past <…>, expired <…>. The standard walk is in `review-screenshots/<date>-walk/`: read its `walk.md` first.
> Pages in scope: <full: …; glance: …, or "every page">. Open your own tab and close it when done; reset the viewport to desktop.
> [Visitor:] Use only the share links; never log in.

- Code-only roles (security, qa, maintainer) run **in parallel**, started first.
- Browser roles (sailor, ux, self-hoster, visitor, marketing) with the built-in browser run **one after
  another**: it is one pane, and two agents driving it at once disturb each other. With the Playwright fallback
  they run **side by side** (at most three), each on a server of its own (`REVIEW_URL`; one agent's changes
  must not show up in another's review). Without the built-in
  browser tools (an editor session) they use the Playwright fallback in `review-rules.md`
  (`.claude/review-browser.mjs`); say so in their prompt, with `REVIEW_DIR` for their screenshot folder.
- An agent's report is not proof: open each report file and check it exists and follows the format.
  If one is missing, say so; do not write it yourself.
- Browser roles: check `review-screenshots/<date>-<agent name>/` has the screenshots the report links
  (`ls`); open two or three to see they show what the report says. If the folder is empty or links are
  broken, send the agent back (SendMessage) to copy them before writing the summary.
- UX: check its Coverage table has the "Stability" column done for the pages in focus (the measured
  checks in `ux-designer.md`; the walk's numbers count). If it had no browser or left them out, tell the owner at once and offer a
  rerun: the summary does not count that run as having checked layout stability, wrapping or alignment.

## 4. Summary
Write `reviews/<date>/summary.md`:
- Header: date, version, focus, roles run.
- **Top items**: findings across roles merged where they describe the same problem (keep every role's
  id, e.g. `S2 = U4`), ranked by severity, then by how many roles saw it; effort next to each.
- **Conflicts between roles** (e.g. UX wants less on the dashboard, the sailor wants more).
- **Open questions for other roles**, collected from each report's section of that name: answer each one
  from the reports or the code, marking it answered (with the source) or passed to the owner.
- **Challenges to earlier decisions**, collected, with the roles that raised them.
- **Compared with the last review**: if an earlier `reviews/*/summary.md` exists, mark each item new /
  still open / fixed (check fixed ones in the code).
- Links to each role's report and its screenshot folder; a top item links its screenshot.

## 5. Finish
- Stop the review server (stop its background task) if you started it.
- Tell the owner the 3–5 most important items in plain words and the summary's path, show the
  screenshots of those items with SendUserFile (`display: render`), then ask which to turn into work. Do not change code, open issues, commit or push as part of the review.
- Security findings never leave `reviews/` (see `SECURITY.md`).

## 6. Planning a feature (consults, not reviews)
Used when the owner gives a feature brief to plan, not a review focus.
- Match the brief against the table "Choosing roles for a planned feature" in `.claude/review-rules.md`.
- Propose the matching roles to the owner, one line each with the reason, at most two or three. Wait for a yes.
- Run only the approved roles as a planning consult: the prompt is "Consult for planning: <brief>", and
  each agent follows "Planning consult" in `review-rules.md`. The UX agent has its own consult mode.
  Consults use no browser, so the approved roles can run in parallel; they write no report files and answer in reply.
- Collect the answers in the plan, with each role's open questions, and show the owner which choices remain.
