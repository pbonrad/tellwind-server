# Security policy

Tellwind stores where a boat is and has been, so security problems matter. Thanks for reporting
them responsibly.

## Reporting a vulnerability

Please report security problems **privately**, not in a public issue: use
[**Report a vulnerability**](https://github.com/pbonrad/tellwind-server/security/advisories/new)
on the repository's *Security* tab. Only the maintainer sees your report.

Helpful to include:
- the version (image tag or commit) and how Tellwind is set up (reverse proxy, Docker);
- what an attacker can do, and the steps to reproduce it;
- whether it needs an account, an API key or a share link.

Tellwind is a spare-time project. Reports are answered as soon as possible, and fixes go out as
a new release with a note in the release notes, crediting you if you like.

## Supported versions

Security fixes go into the newest release. Tellwind is at version 0.x: please update to the
latest release (`docker compose pull && docker compose up -d`) before reporting.

## In scope

The server and the web app in this repository: authentication, sessions, API keys, share links,
what shared pages reveal, uploads and imports. The boat-side plugin has its own repository,
[signalk-tellwind](https://github.com/pbonrad/signalk-tellwind).

Two things to know about the boat's API key and the course (since 0.26):
- The key can read, add and delete the boat's planned routes, besides uploading.
- Someone with an account on the server (owner or crew) can ask the boat to follow a route. The plugin
  does so only if course control was switched on aboard. It never switches a pilot on, never replaces a
  plotter's course and starts or stops nothing while the pilot is in Track mode. A way around any of these is a
  security problem: please report it.

Your reverse proxy and server setup are outside Tellwind. The README's installation section has
the recommended setup.
