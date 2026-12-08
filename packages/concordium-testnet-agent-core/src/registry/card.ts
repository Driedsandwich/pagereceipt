import { lookup } from 'node:dns'
import { request } from 'node:https'
import { BlockList, isIP } from 'node:net'
import { createBrotliDecompress, createGunzip, createInflate } from 'node:zlib'
import { object } from '../common.js'

const maxBody = 1024 * 1024
const deadline = 10_000
const denied = new BlockList()
for (const [net, prefix] of [
  ['0.0.0.0', 8], ['10.0.0.0', 8], ['100.64.0.0', 10], ['127.0.0.0', 8],
  ['169.254.0.0', 16], ['172.16.0.0', 12], ['192.0.0.0', 24], ['192.0.2.0', 24],
  ['192.88.99.0', 24], ['192.168.0.0', 16], ['198.18.0.0', 15], ['198.51.100.0', 24],
  ['203.0.113.0', 24], ['224.0.0.0', 3],
] as const) denied.addSubnet(net, prefix)
const globalV6 = new BlockList()
globalV6.addSubnet('2000::', 3, 'ipv6')
for (const [net, prefix] of [['2001::', 23], ['2001:db8::', 32], ['2002::', 16], ['3fff::', 20]] as const) {
  denied.addSubnet(net, prefix, 'ipv6')
}

function publicIp(ip: string): boolean {
  const family = isIP(ip)
  return family === 4 ? !denied.check(ip, 'ipv4') :
    family === 6 && globalV6.check(ip, 'ipv6') && !denied.check(ip, 'ipv6')
}

export function publicCardUrl(value: unknown): URL {
  if (typeof value !== 'string' || !/^https:\/\//i.test(value) || /[\s\\#]/.test(value) ||
    value.length > 4096) throw new Error()
  const url = new URL(value)
  const host = url.hostname.replace(/^\[|\]$|\.$/g, '')
  if (url.username || url.password || value.split('/')[2].includes('@') ||
    (isIP(host) ? !publicIp(host) : !host.includes('.') || /\.(localhost|local|internal|home\.arpa)$/.test(host))) throw new Error()
  return url
}

export async function fetchCardBytes(value: string): Promise<Uint8Array> {
  const url = publicCardUrl(value)
  // The HTTPS socket uses these checked DNS answers directly while retaining the URL's TLS hostname.
  return new Promise((resolve, reject) => {
    const req = request(url, {
      agent: false,
      signal: AbortSignal.timeout(deadline),
      headers: { 'accept-encoding': 'gzip, deflate, br' },
      lookup(host, options, callback) {
        lookup(host, { all: true, family: options.family }, (error, addresses) => {
          if (error || !addresses.length || !addresses.every(({ address }) => publicIp(address))) {
            callback(Object.assign(new Error(), { code: 'EHOSTUNREACH' }), '', 0)
          } else if (options.all) {
            callback(null, addresses)
          } else {
            callback(null, addresses[0].address, addresses[0].family)
          }
        })
      },
    }, async (response) => {
      try {
        if (!response.statusCode || response.statusCode < 200 || response.statusCode >= 300) throw new Error()
        const encoding = response.headers['content-encoding']
        const decoder = encoding === 'gzip' ? createGunzip() : encoding === 'deflate' ? createInflate() :
          encoding === 'br' ? createBrotliDecompress() : undefined
        if (encoding && encoding !== 'identity' && !decoder) throw new Error()
        let transmitted = 0
        const stream = decoder ?? response
        if (decoder) {
          response.on('data', (chunk: Buffer) => {
            transmitted += chunk.length
            if (transmitted > maxBody) req.destroy(new Error())
          })
          response.on('error', (error) => decoder.destroy(error))
          response.pipe(decoder)
        }
        const chunks: Buffer[] = []
        let size = 0
        for await (const chunk of stream) {
          size += chunk.length
          if (size > maxBody) throw new Error()
          chunks.push(chunk)
        }
        resolve(Buffer.concat(chunks, size))
      } catch {
        req.destroy()
        reject(new Error())
      }
    })
    req.on('error', () => reject(new Error()))
    req.end()
  })
}

export const extensionUri = 'https://docs.concordium.com/a2a-extensions/concordium-badge/v1'
const registrationType = 'https://eips.ethereum.org/EIPS/eip-8004#registration-v1'
export function parseCard(bytes: Uint8Array): unknown {
  const text = new TextDecoder('utf-8', { fatal: true }).decode(bytes)
  const card: unknown = JSON.parse(text)
  // JSON.parse accepts repeated property names. A badge must have one interpretation.
  const containers: (Set<string> | null)[] = []
  for (const match of text.matchAll(/"(?:[^"\\]|\\[\s\S])*"|[{}\[\]]/g)) {
    const token = match[0]
    if (token === '{') containers.push(new Set())
    else if (token === '[') containers.push(null)
    else if (token === '}' || token === ']') containers.pop()
    else {
      const properties = containers.at(-1)
      let next = match.index + token.length
      while (/\s/.test(text.charAt(next))) next++
      if (properties && text[next] === ':') {
        const property: string = JSON.parse(token)
        if (properties.has(property)) throw new Error()
        properties.add(property)
      }
    }
  }
  return card
}

export function basicCard(value: unknown): value is Record<string, unknown> {
  return object(value) && value.type === registrationType &&
    typeof value.name === 'string' && !!value.name.trim() && typeof value.description === 'string' &&
    typeof value.version === 'string' && Array.isArray(value.supportedInterfaces) && value.supportedInterfaces.length > 0 &&
    value.supportedInterfaces.every((item) => object(item) && typeof item.url === 'string' &&
      typeof item.protocolBinding === 'string' && typeof item.protocolVersion === 'string') &&
    Array.isArray(value.defaultInputModes) && value.defaultInputModes.every((mode) => typeof mode === 'string') &&
    Array.isArray(value.defaultOutputModes) && value.defaultOutputModes.every((mode) => typeof mode === 'string') &&
    Array.isArray(value.skills) && value.skills.every((skill) => object(skill) && typeof skill.id === 'string' &&
      typeof skill.name === 'string' && typeof skill.description === 'string' && Array.isArray(skill.tags)) &&
    (value.capabilities === undefined || object(value.capabilities))
}
