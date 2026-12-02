/**
 * English interface texts. Every text the app shows lives in a file like this one; another language
 * is another file with the same keys (`Messages`), registered in `index.ts`.
 *
 * `{name}` is replaced by a value. Keys ending in `_one` / `_other` are plural forms, chosen by
 * `count` (Intl.PluralRules); languages with more forms add `_few`, `_many` … as needed.
 */
export const en = {
  'app.name': 'Tellwind',
  'app.tagline': 'Follow the boat',
  'app.loading': 'Loading…',
  'app.skipToContent': 'Skip to content',

  'nav.main': 'Main',
  'nav.dashboard': 'Dashboard',
  'nav.tracks': 'Tracks',
  'nav.trips': 'Trips',
  'nav.imports': 'Imports',

  'boat.unnamed': 'Unnamed boat',
  'boat.switch': 'Boat',

  'login.title': 'Log in',
  'login.username': 'Username',
  'login.password': 'Password',
  'login.submit': 'Log in',
  'login.submitting': 'Logging in…',
  'login.failed': 'Wrong username or password.',
  'login.rateLimited': 'Too many attempts. Please try again in a few minutes.',
  'login.error': 'Logging in did not work: {message}',

  'user.menu': 'Account',
  'user.signedInAs': 'Logged in as {username}',
  'user.logout': 'Log out',

  'noBoats.title': 'No boat yet',
  'noBoats.text':
    'A boat appears here once the Tellwind Logger plugin has uploaded data, or after creating its API key on the server:',

  'comingSoon.title': 'Coming soon',
  'comingSoon.text': 'This part of Tellwind is not built yet.',

  'share.title': 'Shared trip',
  'share.comingSoon': 'Shared pages are not built yet.',

  'error.title': 'Something went wrong',
  'error.notFound': 'This page does not exist.',
  'error.backHome': 'Back to the start',
  'error.retry': 'Try again',
  'error.offline': 'The server cannot be reached. Check the connection and try again.',

  'count.tracks_one': '{count} track',
  'count.tracks_other': '{count} tracks',
} as const

export type MessageKey = keyof typeof en
export type Messages = Record<MessageKey, string>
