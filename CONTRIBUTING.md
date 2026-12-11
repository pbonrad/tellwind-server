# Contributing to Tellwind

Thanks for taking an interest. Bug reports, ideas and pull requests are all welcome.

## Reporting a bug or suggesting something

Open an [issue](https://github.com/pbonrad/tellwind-server/issues/new/choose). The templates ask
for what helps most: versions, how you installed Tellwind, and what happened.
- **The boat side:** problems with recording or uploading belong in the plugin's repository,
  [signalk-tellwind](https://github.com/pbonrad/signalk-tellwind/issues).
- **Security problems:** report them privately, never in an issue. See [SECURITY.md](SECURITY.md).

Please don't post real positions, share links or API keys in issues. Logs never contain API keys,
but share links and screenshots may show where your boat is.

## Working on the code

The [README](README.md#development) explains the setup: Node.js ≥ 24.2 and Docker, then
`npm install`, `npm run db:up` and `npm test`. You don't need a boat: the simulator
(`npm run simulate`) and the Signal K demo (`npm run demo:up`) send realistic data.

[CLAUDE.md](CLAUDE.md) describes the architecture, the design decisions and the rules behind
them, for people and coding agents alike. Read the parts that touch your change.

### Before you open a pull request

- **For a larger change, open an issue first,** so we can agree on the approach before you put
  time into it.
- **Run the checks:** `npm run typecheck`, `npm test`, and for changes to the web app
  `npm run build && npm run e2e`. CI runs the same checks, and a pull request needs them to pass.
- **Add or adjust tests.** Server tests run against a real PostgreSQL database and check every
  response against the OpenAPI contract.
- **Keep the README in sync** when behaviour, configuration or commands change.
- **Optional: a role review.** With Claude Code, `/role-review <roles> "<focus>"` looks at a change as a
  sailor, UX designer, security officer, quality engineer, self-hoster, share-link visitor or marketer
  (`.claude/agents/`); browser roles use a local review server with simulator data (`npm run review:env`).
  Reports land in `reviews/` and are not committed.

### Rules that matter here

- **Contracts:** `contract/api.yaml` describes the web app's API. Run `npm run gen:api` after
  changing it. `contract/ingest.yaml` (the upload format) belongs to the plugin: changes are made
  there first, then copied here.
- **Migrations are append-only:** never edit an applied one; add a new file in `server/migrations/`.
- **Privacy:** shared pages show only data inside the shared time and never `electrical.*` values.
  Every read of records must leave out hidden ranges and GPS glitches.
- **Texts and units:** all texts live in `web/src/i18n/en.ts`, and all unit conversions in
  `web/src/format/units.ts`. Translations are new files with the same keys.
- **No real location data** in tests, fixtures or screenshots. Use the simulator, or anonymize
  the data first.
- **Secrets:** never log API keys, session cookies or `Authorization` headers.

## License

Tellwind is licensed under the [Apache License 2.0](LICENSE). By contributing, you agree that
your contribution is licensed the same way.
