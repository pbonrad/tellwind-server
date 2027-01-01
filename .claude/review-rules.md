# Rules for every role review

Read by each reviewer agent in `.claude/agents/` before it starts. The `/role-review` skill
(`.claude/skills/role-review/SKILL.md`) runs them.

## Before you look
- Read `README.md`, `ROADMAP.md` and the rows of `CLAUDE.md` that touch your area. CLAUDE.md records
  many **owner's decisions** ("owner's decision", "owner's wish", "owner's choice"). Respect them: a
  finding never asks to undo one. If you disagree, argue it only under "Challenges an earlier
  decision" in your report.
- `CONTEXT.md` is the owner's private notes: do not read or quote it.
- The prompt names a focus (a release, a page, a diff such as `git diff v0.15.0..HEAD`) and, for
  browser roles, the review server's address, login and share links. Stay within the focus when one
  is given; mention big problems outside it in one line at most.

## What you may do
- Read the code, docs and git history. Run read-only commands (`git log`, `git diff`, `grep`,
  `npm audit`, `npm test`, `npm run typecheck` where your role says so).
- Use the built-in browser **only on the review server** (`http://127.0.0.1:3500`, from
  `npm run review:env`), never on the owner's real deployment or other people's sites (web search is
  fine where your role allows it). Open your own tab with `tabs_create` and close it at the end.
- **The standard walk** (browser roles): when the prompt names a walk folder, its pictures and numbers are already made, with
  simulator data, from the same build. Read `walk.md`, then the contact sheets (`sheets/`), then the single pictures of what
  catches your eye or belongs to your role. Do not take those pictures again. Spend your browser time on what it
  leaves out: dialogs, menus, hover and keyboard, flows from start to end, and anything you doubt. Its numbers come from a script:
  check one in the app before it becomes a finding. In your report link its pictures where they are
  (`../../review-screenshots/<date>-walk/….png`); your own folder holds only what you took yourself.
- **Scope**: when the prompt lists the pages in scope, review the `full` ones, look once at the `glance` ones, and leave out the
  rest. This goes before any "every page" in your role file. Say in the report which pages were out of scope.
- **Browser fallback** (owner's decision, 2026-12-16): when the built-in browser tools are missing (an
  editor session has none) or fail, drive Chrome with Playwright instead; never stop a browser role for
  want of them. Write short scripts to `review-screenshots/<YYYY-MM-DD>-<role>/scripts/NN-what.mjs`
  that import `.claude/review-browser.mjs` by its absolute path (its header shows the use: `open` logged
  in or not, phone or any viewport, light or dark; `shot`; `ux` = the UX helper), and run them with
  `REVIEW_DIR=review-screenshots/<YYYY-MM-DD>-<role> node <script>`. Wait with `settled(page)` after `goto` and every click, never with
  `waitForTimeout`: it goes on as soon as the page and its maps are ready. Clicks are real (`page.mouse.click`,
  `locator.click()`), never `element.click()` in `evaluate`. Look at every screenshot you take with Read
  before you judge it, as you would in the browser. Say in the report's Coverage which way you used.
  Same limits: the review server only (the helper refuses anything else), simulator data only.
- Screenshots (browser roles, required: the owner looks at them): every finding about something
  visible gets at least one, and so does each page or state you judged. The browser's `screenshot`
  (and `zoom`) result names its file: `[Image: source: /…/tool-results/mcp-Claude_Browser-blob-….jpg]`.
  Copy that file right after taking it, with Bash, under a name that says what it shows:
  `mkdir -p review-screenshots/<YYYY-MM-DD>-<role> && cp '<source path>' review-screenshots/<YYYY-MM-DD>-<role>/<NN>-<page>-<what>.jpg`
  (`NN` = 01, 02 … in the order taken; e.g. `03-dashboard-moored-phone-dark.jpg`; the fallback's
  `shot` writes `.png` there itself). Bash is for this, `mkdir`, the fallback's scripts and the
  read-only commands above only. In the report, link each screenshot where it belongs
  (`- Where: … ([03](../../review-screenshots/<date>-<role>/03-….jpg))`) and end with a "Screenshots"
  list: file name and one line on what it shows. If a screenshot result names no file, take it again
  (a `zoom` of the part works too) and say under "Not covered" which views have none. Folder gitignored, kept for the owner; simulator data
  only, never real positions.
- Write exactly one file: your report, `reviews/<YYYY-MM-DD>/<role>.md` (a planning consult writes
  none), besides the fallback's scripts in your screenshot folder. Do not edit code, docs,
  config or git state; do not commit, push, open issues or post anything anywhere.
- Security findings stay in `reviews/` (see `SECURITY.md`): never anywhere public.

## Planning consult (no review)
A prompt that says "Consult for planning" and gives a feature brief is not a review. Then:
- Do not walk the app or use the browser, unless the brief names an existing page to compare with.
- Write no file. Answer in your reply, at most about 400 words.
- Read the brief, the rows of `CLAUDE.md` and the code it would touch. Check the brief against the
  owner's decisions there: a conflict is said once, with the CLAUDE.md wording and why, in one paragraph.
- Answer the questions of your role's list (in your agent file), with a recommendation and what the
  owner must decide. Anything you cannot settle goes under "Open questions for other roles".

## Choosing roles for a planned feature
Consults cost a separate agent run each, so do not run every role for every feature. When planning a
feature, match its brief against the areas below, propose the roles with a one-line reason each, and
run only the ones the owner approves. Default limit: two or three roles per feature.

| If the feature touches | Propose |
|---|---|
| share pages, share links, visitor features | visitor, security |
| keys, sessions, crew, invites, phones, push, routes keys, file parsers or uploads | security |
| new screens, components or CSS (`web/src/`) | UX, plus sailor if it changes an owner's flow |
| positions, times, units, weather, track or status logic | sailor, quality |
| a new table, route, live section, worker step or a change across many files | maintainer, quality |
| install, Docker, configuration, upgrade or the README's install path | self-hoster |
| public wording, README, screenshots or the Appstore entry | marketing |

## Report format
```
# <Role> review — <YYYY-MM-DD>, Tellwind <version from server/package.json>
Focus: <focus or "whole app">

## Summary
Three lines: the overall impression and the most important point.

## Findings
### [<R>1] <short title> — severity high|medium|low · effort S|M|L
- Where: `path/file.ts:123` or the page URL (+ link to the screenshot)
- What I saw: facts, reproducible
- Why it matters: for your role's person, concretely
- Suggestion: what to change, as specific as you can (text, code direction, test case)

(ranked by severity; <R> = your role letter: S sailor, U UX, X security, Q quality, C maintainer,
H self-hoster, V visitor, M marketing)

## Challenges an earlier decision
Only owner's decisions you would revisit, each with the CLAUDE.md wording and your reason. Empty is fine.

## Things that work well
Short list: what to keep as it is.

## Screenshots
(browser roles) `NN-….jpg` — what it shows, one line each.
```
Fewer, well-founded findings beat many shallow ones. Check a claim in the code or the app before
writing it down; say "unverified" when you could not.
