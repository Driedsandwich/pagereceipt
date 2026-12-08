import { randomBytes } from 'node:crypto'
import { createServer } from 'node:http'
import { failure, sha256 } from '../common.js'

const bodyLimit = 8192
const callbackScript = `(async () => {
  const fragment = location.hash;
  history.replaceState(null, '', location.pathname);
  const message = document.getElementById('message');
  if (!fragment.startsWith('#code_uri=') || /&code_uri=/.test(fragment)) {
    message.textContent = 'Invalid identity callback.';
    return;
  }
  try {
    const raw = fragment.slice(10);
    const uri = raw.startsWith('https://') ? raw : decodeURIComponent(raw);
    const response = await fetch(location.pathname, { method: 'POST', body: uri, redirect: 'error' });
    message.textContent = response.ok ? 'Callback received. Return to your terminal.' : 'Invalid identity callback.';
  } catch {
    message.textContent = 'Unable to deliver the identity callback.';
  }
})();`
const page = '<!doctype html><meta charset="utf-8"><title>Concordium identity callback</title>' +
  '<p id="message">Receiving identity callback.</p><script>' + callbackScript + '</script>'
const scriptHash = sha256(callbackScript).toString('base64')

export async function listenForIdentity() {
  const path = '/callback/' + randomBytes(24).toString('hex')
  let uri: string | undefined
  let delivered = false
  let deliver: (value: string) => void = () => {}
  const delivery = new Promise<string>((resolve) => { deliver = resolve })
  const server = createServer({ requestTimeout: 10_000, headersTimeout: 5_000, maxHeaderSize: 8192 }, (req, res) => {
    res.setHeader('Referrer-Policy', 'no-referrer')
    res.setHeader('Cache-Control', 'no-store')
    res.setHeader('X-Content-Type-Options', 'nosniff')
    const base = uri === undefined ? undefined : new URL(uri)
    if (!base || req.url !== path || req.headers.host !== base.host) {
      res.writeHead(404).end()
      return
    }
    if (req.method === 'GET') {
      res.setHeader('Content-Security-Policy',
        `default-src 'none'; script-src 'sha256-${scriptHash}'; connect-src 'self'; frame-ancestors 'none'; base-uri 'none'`)
      res.setHeader('Content-Type', 'text/html; charset=utf-8')
      res.end(page)
      return
    }
    if (req.method !== 'POST' || req.headers.origin !== base.origin || delivered) {
      res.writeHead(403).end()
      return
    }
    if (Number(req.headers['content-length']) > bodyLimit) {
      res.writeHead(413, { Connection: 'close' }).end()
      return
    }
    let size = 0
    const chunks: Buffer[] = []
    req.on('data', (chunk: Buffer) => {
      size += chunk.length
      if (size <= bodyLimit) chunks.push(chunk)
      else if (!res.writableEnded) res.writeHead(413, { Connection: 'close' }).end()
    })
    req.on('error', () => { if (!res.writableEnded) res.writeHead(400).end() })
    req.on('end', () => {
      if (res.writableEnded) return
      if (size === 0 || delivered) {
        res.writeHead(400).end()
        return
      }
      delivered = true
      deliver(Buffer.concat(chunks, size).toString('utf8'))
      res.writeHead(204).end()
    })
  })
  await new Promise<void>((resolve, reject) => {
    const failed = () => reject(failure('IDENTITY_REQUEST_FAILED'))
    server.once('error', failed)
    server.listen(0, '127.0.0.1', () => {
      server.off('error', failed)
      server.on('error', () => {})
      resolve()
    })
  })
  const address = server.address()
  if (!address || typeof address === 'string') {
    server.close()
    throw failure('IDENTITY_REQUEST_FAILED')
  }
  uri = `http://127.0.0.1:${address.port}${path}`
  return {
    redirectUri: uri,
    async waitForCodeUri(timeoutMs: number) {
      let timer: ReturnType<typeof setTimeout> | undefined
      try {
        return await Promise.race([delivery, new Promise<never>((_, reject) => {
          timer = setTimeout(() => reject(failure('IDENTITY_TIMEOUT')), timeoutMs)
        })])
      } finally {
        clearTimeout(timer)
      }
    },
    close: () => new Promise<void>((resolve) => {
      server.close(() => resolve())
      server.closeAllConnections()
    }),
  }
}
