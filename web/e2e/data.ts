/** Login and boat created by `prepare.mjs` for the browser tests. */
export const E2E = {
  username: 'e2e',
  password: 'e2e-password-123',
  boatId: 'urn:mrn:signalk:uuid:e2e00000-0000-4000-8000-000000000001',
  boatName: 'Testing Tern',
}

/** The browser tests' own database, next to the unit tests' one. Runs side by side need their own E2E_DATABASE and E2E_PORT. */
export function e2eDatabaseUrl(): string {
  const url = new URL(process.env.TEST_DATABASE_URL ?? 'postgres://tellwind:tellwind@127.0.0.1:5432/tellwind_test')
  url.pathname = `/${process.env.E2E_DATABASE ?? 'tellwind_e2e'}`
  return url.toString()
}

export const E2E_PORT = Number(process.env.E2E_PORT ?? 3100)
