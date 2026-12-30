import { Agent, request as httpRequest, type IncomingMessage } from 'node:http'
import type { Readable, Writable } from 'node:stream'
import { pipeline } from 'node:stream/promises'
import { connect, type TLSSocket } from 'node:tls'
import { type Identity, normalizeFingerprint } from './identity'

export const peerIdOf = (socket: TLSSocket): string | undefined => {
  const fingerprint = socket.getPeerCertificate()?.fingerprint256
  return fingerprint ? normalizeFingerprint(fingerprint) : undefined
}

export class WrongDeviceError extends Error {}

interface Target {
  host: string
  port: number
  /** Refuse to talk to anyone but this device. */
  expectedId?: string
}

/** One TLS connection to a device, checked against its certificate before any data is sent. */
export class Connection {
  peerId?: string
  private readonly agent: Agent

  constructor(identity: Identity, target: Target, connectTimeout = 5000, maxSockets = 1) {
    this.agent = new Agent({ keepAlive: true, maxSockets })
    this.agent.createConnection = (_options, callback) => {
      const socket = connect({
        host: target.host,
        port: target.port,
        key: identity.key,
        cert: identity.cert,
        minVersion: 'TLSv1.3',
        // There is no certificate authority here. The fingerprint check below replaces it.
        rejectUnauthorized: false,
      })
      let settled = false
      const settle = (error: Error | null): void => {
        if (settled) return
        settled = true
        clearTimeout(timer)
        if (error) socket.destroy()
        callback?.(error, socket)
      }
      const timer = setTimeout(() => settle(new Error('Connection timed out')), connectTimeout)
      socket.once('error', settle)
      socket.once('close', () => settle(new Error('Connection closed')))
      socket.once('secureConnect', () => {
        this.peerId = peerIdOf(socket)
        if (!this.peerId || (target.expectedId && this.peerId !== target.expectedId)) {
          return settle(new WrongDeviceError('Another device answered at this address'))
        }
        socket.setKeepAlive(true, 10_000)
        settle(null)
      })
      return undefined
    }
  }

  async json<T>(
    method: string,
    path: string,
    body?: unknown,
    options: { signal?: AbortSignal; timeout?: number } = {},
  ): Promise<{ status: number; body: T }> {
    const data = body === undefined ? undefined : Buffer.from(JSON.stringify(body))
    return new Promise((resolve, reject) => {
      const req = httpRequest({
        agent: this.agent,
        host: 'shyrly',
        method,
        path,
        signal: options.signal,
        headers: data ? { 'content-type': 'application/json', 'content-length': data.length } : {},
      })
      if (options.timeout) {
        const timer = setTimeout(() => req.destroy(new Error('No answer')), options.timeout)
        req.once('close', () => clearTimeout(timer))
      }
      req.once('error', reject)
      req.once('response', (res) => {
        readJson(res, 1 << 20).then(
          (parsed) => resolve({ status: res.statusCode ?? 0, body: parsed as T }),
          reject,
        )
      })
      req.end(data)
    })
  }

  /** Streams one file. Resolves with the status code once the receiver has stored it. */
  async upload(
    path: string,
    source: Readable,
    size: number,
    options: { signal: AbortSignal; idleTimeout: number },
  ): Promise<number> {
    const req = httpRequest({
      agent: this.agent,
      host: 'shyrly',
      method: 'PUT',
      path,
      signal: options.signal,
      headers: { 'content-length': size },
    })
    req.setTimeout(options.idleTimeout, () => req.destroy(new Error('Connection lost')))
    const response = new Promise<number>((resolve, reject) => {
      req.once('error', reject)
      req.once('response', (res) => {
        res.resume()
        res.once('error', reject)
        res.once('end', () => resolve(res.statusCode ?? 0))
        // An early answer is a refusal: stop pushing the rest of the file.
        if (!req.writableEnded) source.destroy()
      })
    })
    const [sent, answered] = await Promise.allSettled([pipeline(source, req), response])
    if (answered.status === 'fulfilled' && answered.value !== 200) return answered.value
    if (sent.status === 'rejected') throw sent.reason
    if (answered.status === 'rejected') throw answered.reason
    return answered.value
  }

  /** Posts a request whose answer keeps coming, one JSON value per line, until the other side ends it. */
  async follow<T>(
    path: string,
    body: unknown,
    signal: AbortSignal,
    onLine: (line: T) => void,
  ): Promise<{ status: number; error?: string }> {
    const data = Buffer.from(JSON.stringify(body))
    const res = await new Promise<IncomingMessage>((resolve, reject) => {
      const headers = { 'content-type': 'application/json', 'content-length': data.length }
      httpRequest({ agent: this.agent, host: 'shyrly', method: 'POST', path, signal, headers })
        // Stays attached, because a lost connection is also reported here.
        .on('error', reject)
        .once('response', resolve)
        .end(data)
    })
    const status = res.statusCode ?? 0
    if (status !== 200) {
      const { error } = ((await readJson(res, 1 << 16)) ?? {}) as { error?: string }
      return { status, error }
    }
    let rest = ''
    res.setEncoding('utf8')
    for await (const chunk of res) {
      const lines = (rest + chunk).split('\n')
      rest = lines.pop()!
      if (rest.length > 1 << 16) throw new Error('Message too large')
      for (const line of lines) onLine(JSON.parse(line) as T)
    }
    return { status }
  }

  /** Fetches part of a file into "output". Both ends are included. */
  async download(path: string, start: number, end: number, output: Writable): Promise<void> {
    const res = await new Promise<IncomingMessage>((resolve, reject) => {
      const headers = { range: `bytes=${start}-${end}` }
      const req = httpRequest({ agent: this.agent, host: 'shyrly', path, headers })
      req.on('error', reject).once('response', resolve).end()
      // A finished request leaves its connection open for the next file.
      output.once('close', () => output.writableFinished || req.destroy())
    })
    if (res.statusCode !== 200) {
      res.destroy()
      throw new Error('The file is no longer offered')
    }
    await pipeline(res, output)
  }

  close(): void {
    this.agent.destroy()
  }
}

export async function readJson(stream: IncomingMessage, limit: number): Promise<unknown> {
  const chunks: Buffer[] = []
  let size = 0
  for await (const chunk of stream) {
    size += chunk.length
    if (size > limit) throw new Error('Message too large')
    chunks.push(chunk)
  }
  return size === 0 ? undefined : JSON.parse(Buffer.concat(chunks).toString('utf8'))
}
