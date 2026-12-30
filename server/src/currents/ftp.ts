import { connect, type Socket } from 'node:net'

/**
 * Reads files from a public FTP server (BSH offers its currents nowhere else), which `fetch` cannot. Only listing and reading, anonymous,
 * passive (this side opens every connection, so it works from a container), one command after the other.
 */
export interface FtpFolder {
  names(): Promise<string[]>
  /** A file of at most `most` bytes. */
  get(name: string, most: number): Promise<Buffer>
}

/** Silence for so long is a failure. */
const SILENT_MS = 30_000
const LINES_MOST = 64_000
const LIST_MOST = 1_000_000

/** Opens a folder for `work` and closes the connection after it. */
export async function ftpFolder<T>(url: string, work: (folder: FtpFolder) => Promise<T>, opts: { timeoutMs: number; silentMs?: number }): Promise<T> {
  const { hostname, port, pathname } = new URL(url)
  const silentMs = opts.silentMs ?? SILENT_MS
  const sockets = new Set<Socket>()
  const open = (at: number) => {
    const s = connect({ host: hostname, port: at })
    sockets.add(s)
    s.setTimeout(silentMs, () => s.destroy(new Error('Currents: the FTP server does not answer')))
    return s
  }
  const control = open(Number(port || 21))
  const reply = replies(control)
  const ask = async (command: string, ...expected: number[]) => {
    if (/[\r\n]/.test(command)) throw new Error('Currents: not an FTP command')
    control.write(`${command}\r\n`)
    return expect(await reply(), expected)
  }
  const read = async (command: string, most: number): Promise<Buffer> => {
    const passive = await ask('EPSV', 229)
    const at = Number(/\(\|\|\|(\d+)\|\)/.exec(passive)?.[1])
    if (!(at > 0 && at < 65_536)) throw new Error('Currents: the FTP server names no port')
    // the same host whatever the server says, never another one
    const data = open(at)
    const all = body(data, most)
    all.catch(() => {})
    try {
      await ask(command, 125, 150)
      // nothing is said here while the file comes, which may take longer
      control.setTimeout(0)
      const file = await all
      control.setTimeout(silentMs)
      // the end of the data may also be a connection that broke off
      expect(await reply(), [226, 250])
      return file
    } finally {
      data.destroy()
      sockets.delete(data)
    }
  }
  const late = setTimeout(() => sockets.forEach((s) => s.destroy(new Error('Currents: the FTP server is too slow'))), opts.timeoutMs)
  try {
    expect(await reply(), [220])
    if ((await ask('USER anonymous', 331, 230)).startsWith('331')) await ask('PASS anonymous', 230)
    await ask('TYPE I', 200)
    await ask(`CWD ${pathname}`, 250)
    return await work({
      names: async () => (await read('NLST', LIST_MOST)).toString('latin1').split(/\r?\n/).filter(Boolean),
      get: (name, most) => read(`RETR ${name}`, most),
    })
  } finally {
    clearTimeout(late)
    sockets.forEach((s) => s.destroy())
  }
}

function expect(reply: string, codes: number[]): string {
  if (!codes.includes(Number(reply.slice(0, 3)))) throw new Error(`Currents: FTP ${reply.slice(0, 3)}`)
  return reply
}

/** The server's replies one by one, those of several lines by their last. */
function replies(socket: Socket): () => Promise<string> {
  const ready: string[] = []
  const waiting: { done: (r: string) => void; fail: (e: Error) => void }[] = []
  let text = ''
  let several: string | undefined
  let failed: Error | undefined
  const fail = (err: Error) => {
    failed ??= err
    for (const w of waiting.splice(0)) w.fail(failed)
  }
  socket.setEncoding('latin1')
  socket.on('error', fail)
  socket.on('close', () => fail(new Error('Currents: the FTP server hung up')))
  socket.on('data', (part: string) => {
    text += part
    if (text.length > LINES_MOST) return void socket.destroy(new Error('Currents: not an FTP server'))
    const lines = text.split(/\r?\n/)
    text = lines.pop()!
    for (const line of lines) {
      if (several ? !line.startsWith(`${several} `) : /^\d{3}-/.test(line)) {
        several ??= line.slice(0, 3)
        continue
      }
      several = undefined
      const next = waiting.shift()
      if (next) next.done(line)
      else ready.push(line)
    }
  })
  return () => new Promise((done, fails) => (ready.length ? done(ready.shift()!) : failed ? fails(failed) : waiting.push({ done, fail: fails })))
}

function body(socket: Socket, most: number): Promise<Buffer> {
  return new Promise((done, fail) => {
    const parts: Buffer[] = []
    let size = 0
    socket.on('data', (part: Buffer) => {
      parts.push(part)
      if ((size += part.length) > most) socket.destroy(new Error('Currents: the file is too large'))
    })
    socket.on('end', () => done(Buffer.concat(parts)))
    socket.on('error', fail)
    socket.on('close', () => fail(new Error('Currents: the FTP server hung up')))
  })
}
