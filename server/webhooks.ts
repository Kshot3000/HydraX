import { createHmac } from 'node:crypto'
import { type LookupAddress, lookup } from 'node:dns'
import { request } from 'node:https'
import { BlockList, type LookupFunction, isIPv6 } from 'node:net'

/** Tries again after these many seconds. */
const RETRIES = [5, 30, 120, 600, 3600]
const TIMEOUT = 10_000
const MAX_WAITING = 10_000

// Anyone can set up a chain, so its address must not reach into the server's own network.
const inside = new BlockList()
for (const [net, bits] of [['0.0.0.0', 8], ['10.0.0.0', 8], ['100.64.0.0', 10], ['127.0.0.0', 8], ['169.254.0.0', 16], ['172.16.0.0', 12], ['192.0.0.0', 24], ['192.0.2.0', 24], ['192.88.99.0', 24], ['192.168.0.0', 16], ['198.18.0.0', 15], ['198.51.100.0', 24], ['203.0.113.0', 24], ['224.0.0.0', 3]] as const) inside.addSubnet(net, bits, 'ipv4')
const outside = new BlockList()
outside.addSubnet('2000::', 3, 'ipv6')
for (const [net, bits] of [['2001::', 23], ['2001:db8::', 32], ['2002::', 16]] as const) inside.addSubnet(net, bits, 'ipv6')

export const isPublic = (ip: string) => (isIPv6(ip) ? outside.check(ip, 'ipv6') && !inside.check(ip, 'ipv6') : !inside.check(ip, 'ipv4'))

const publicLookup: LookupFunction = (host, options, done) =>
  lookup(host, { ...options, all: true }, (error, found) => {
    const list = (found ?? []) as LookupAddress[]
    if (error || !list.length || !list.every((a) => isPublic(a.address))) return done(error ?? new Error('That address is not on the public internet'), '', 4)
    if (options.all) return (done as unknown as (e: null, a: LookupAddress[]) => void)(null, list)
    done(null, list[0]!.address, list[0]!.family)
  })

/** `t` is when it was sent, and `v1` the HMAC-SHA256 of `<t>.<body>` with the chain's secret. */
export const signature = (secret: string, body: string, seconds: number) => `t=${seconds},v1=${createHmac('sha256', secret).update(`${seconds}.${body}`).digest('hex')}`

function send(url: string, secret: string, body: string): Promise<void> {
  const { hostname } = new URL(url)
  const ip = hostname.replace(/^\[|\]$/g, '')
  // Node looks up names, but not addresses that are already numbers.
  if (/^[\d.]+$|:/.test(ip) && !isPublic(ip)) return Promise.reject(new Error('That address is not on the public internet'))
  return new Promise((done, fail) => {
    const req = request(url, { method: 'POST', lookup: publicLookup, signal: AbortSignal.timeout(TIMEOUT), headers: { 'content-type': 'application/json', 'content-length': Buffer.byteLength(body), 'hydrax-signature': signature(secret, body, Math.floor(Date.now() / 1000)) } }, (res) => {
      res.resume()
      // A redirect isn't followed, since it could lead anywhere.
      if (res.statusCode! >= 200 && res.statusCode! < 300) done()
      else fail(new Error(`answered ${res.statusCode}`))
    })
    req.on('error', fail)
    req.end(body)
  })
}

/** Tells a chain's own server about its sales. A receiver that is down hears about them later, for a little over an hour. */
export class Webhooks {
  private waiting = new Set<NodeJS.Timeout>()

  constructor(private readonly deliver = send) {}

  post(url: string, secret: string, body: string, attempt = 0) {
    this.deliver(url, secret, body).catch((e: Error) => {
      const wait = RETRIES[attempt]
      if (wait === undefined || this.waiting.size >= MAX_WAITING) return console.error(`Gave up on a notification to ${new URL(url).host}: ${e.message}`)
      const timer = setTimeout(() => {
        this.waiting.delete(timer)
        this.post(url, secret, body, attempt + 1)
      }, wait * 1000)
      this.waiting.add(timer)
    })
  }

  stop() {
    this.waiting.forEach(clearTimeout)
    this.waiting.clear()
  }
}
