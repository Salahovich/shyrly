import type { ServerResponse } from 'node:http'

export function reply(res: ServerResponse, status: number, body: unknown): void {
  if (res.destroyed || res.writableEnded) return
  // Leftover upload data would be read as the next request, so refusals close the connection.
  if (status !== 200) res.setHeader('connection', 'close')
  res.writeHead(status, { 'content-type': 'application/json' }).end(JSON.stringify(body))
}
