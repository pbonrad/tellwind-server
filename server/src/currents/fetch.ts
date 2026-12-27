import { VERSION } from '../version.ts'

/** A file of at most `most` bytes. */
export async function download(ask: typeof fetch, url: string, opts: { most: number; timeoutMs: number }): Promise<Buffer> {
  const res = await ask(url, {
    headers: { 'User-Agent': `Tellwind/${VERSION} (+https://github.com/pbonrad/tellwind-server)` },
    signal: AbortSignal.timeout(opts.timeoutMs),
  })
  if (!res.ok) throw new Error(`Currents: HTTP ${res.status}`)
  const parts: Uint8Array[] = []
  let size = 0
  for await (const part of res.body ?? []) {
    size += part.length
    if (size > opts.most) throw new Error('Currents: the file is too large')
    parts.push(part)
  }
  return Buffer.concat(parts)
}
