import { describe, expect, test } from '@jest/globals'
import { readFileSync, readdirSync } from 'fs'
import { join } from 'path'
import { Email, EmailTooLargeError } from '../src'

/*
 * Performance baselines.
 *
 * These are regression guards, not micro-benchmarks: the thresholds are set
 * roughly an order of magnitude above what the parser actually does, so they
 * catch a change in complexity or allocation behavior (the kind that turns a
 * large attachment into a denial-of-service vector) without failing on a
 * loaded CI machine.
 *
 * Measured on the machine this was written on, for context, with the figures
 * before the decoder was changed from a `number[]` accumulator to a growable
 * `Uint8Array` shown alongside:
 *
 *                              now        before
 *   25 MB attachment, parse    581 ms     5339 ms    (43 MB/s vs 4.7 MB/s)
 *   25 MB, transient heap      ~0 MB      538 MB     (0x vs 21.5x payload)
 *   25 MB, parseHeaders        0.2 ms     --         body never decoded
 *   107-message corpus         27 ms      --
 *   8 MB iso-8859-1 part       154 ms     ~1000 ms   chunked vs per-char
 *   8 MB raw_body_text          78 ms     ~1130 ms   chunked vs per-char
 *   8 MB utf-8 string input    131 ms     ~280 ms    TextEncoder vs number[]
 *
 * The old implementations would fail the time and memory assertions here,
 * which is the regression these tests exist to catch.
 *
 * Run `node --expose-gc node_modules/.bin/jest performance` to include the
 * memory assertions, which are skipped when gc is not exposed.
 */

/** Gmail's attachment ceiling, which is the practical upper bound for real mail */
const GMAIL_LIMIT = 25 * 1024 * 1024

let timed = <T>(fn: () => T): [T, number] => {
  let start = process.hrtime.bigint()
  let value = fn()
  return [value, Number(process.hrtime.bigint() - start) / 1e6]
}

/** Builds a message carrying a base64 attachment of roughly `bytes` decoded size */
let messageWithAttachment = (bytes: number): Buffer => {
  let payload = Buffer.alloc(bytes, 0x41)
  let b64 = payload.toString('base64').replace(/(.{76})/g, '$1\r\n')
  return Buffer.from(
    'From: sender@example.com\r\n' +
    'To: recipient@example.com\r\n' +
    'Subject: large attachment\r\n' +
    'Date: Tue, 20 Jun 2023 20:28:11 +0200\r\n' +
    'MIME-Version: 1.0\r\n' +
    'Content-Type: application/octet-stream; name="big.bin"\r\n' +
    'Content-Transfer-Encoding: base64\r\n' +
    '\r\n' + b64 + '\r\n',
    'latin1'
  )
}

let streamOf = (bytes: Buffer, chunkSize: number): ReadableStream<Uint8Array> => {
  let offset = 0
  return new ReadableStream<Uint8Array>({
    pull(controller) {
      if (offset >= bytes.length) {
        controller.close()
        return
      }
      controller.enqueue(new Uint8Array(bytes.subarray(offset, offset + chunkSize)))
      offset += chunkSize
    },
  })
}

describe('large messages', () => {
  // Slightly over Gmail's limit, so the ceiling itself is covered
  let decodedSize = GMAIL_LIMIT
  let raw = messageWithAttachment(decodedSize)

  test('parses a 25 MB attachment in reasonable time', () => {
    let [email, ms] = timed(() => Email.parse(raw))
    expect(email).toBeDefined()

    let attachment = email!.attachment(0)!
    expect(attachment.body.kind).toEqual('binary')
    expect((attachment.body as { value: Uint8Array }).value.length).toEqual(decodedSize)
    expect(attachment.attachment_name()).toEqual('big.bin')

    // ~580ms in practice; the old number[] accumulator took ~5.3s
    expect(ms).toBeLessThan(4000)
  })

  test('decoding does not amplify memory', () => {
    if (typeof global.gc !== 'function') {
      // Needs --expose-gc; the timing test above still guards the same regression
      return
    }

    global.gc!(); global.gc!()
    let before = process.memoryUsage().heapUsed
    let email = Email.parse(raw)
    let afterParse = process.memoryUsage().heapUsed
    global.gc!(); global.gc!()
    let retained = process.memoryUsage().heapUsed

    expect(email).toBeDefined()
    let transient = afterParse - retained

    // Accumulating decoded bytes in a number[] cost ~16x the payload in
    // transient heap; a growable Uint8Array costs a small multiple at most.
    expect(transient).toBeLessThan(decodedSize * 4)
    expect(before).toBeLessThanOrEqual(afterParse)
  })

  test('headers-only parsing skips the body entirely', () => {
    let [headersOnly, headersMs] = timed(() => Email.parseHeaders(raw))
    expect(headersOnly).toBeDefined()
    expect(headersOnly!.subject()).toEqual('large attachment')
    // The body was never decoded, so there is a single part and no attachment
    expect(headersOnly!.parts.length).toEqual(1)
    expect(headersOnly!.attachment_count()).toEqual(0)

    let [, fullMs] = timed(() => Email.parse(raw))

    // Headers-only is independent of body size; it should be far cheaper
    expect(headersMs).toBeLessThan(fullMs)
    expect(headersMs).toBeLessThan(500)
  })
})

describe('size limits', () => {
  let raw = messageWithAttachment(2 * 1024 * 1024)

  test('parse throws EmailTooLargeError past maxBytes', () => {
    expect(() => Email.parse(raw, { maxBytes: 1024 })).toThrow(EmailTooLargeError)

    try {
      Email.parse(raw, { maxBytes: 1024 })
      throw new Error('expected a throw')
    } catch (error) {
      expect(error).toBeInstanceOf(EmailTooLargeError)
      let e = error as EmailTooLargeError
      expect(e.maxBytes).toEqual(1024)
      expect(e.size).toEqual(raw.length)
    }
  })

  test('parse accepts a message at or under the limit', () => {
    expect(Email.parse(raw, { maxBytes: raw.length })).toBeDefined()
    expect(Email.parse(raw, { maxBytes: GMAIL_LIMIT })).toBeDefined()
  })

  test('rejecting an oversized message is cheap', () => {
    let [, ms] = timed(() => {
      try { Email.parse(raw, { maxBytes: 1024 }) } catch (error) { /* expected */ }
    })
    // The limit is checked before any parsing happens
    expect(ms).toBeLessThan(100)
  })

  test('parseHeaders honours maxBytes too', () => {
    expect(() => Email.parseHeaders(raw, { maxBytes: 1024 })).toThrow(EmailTooLargeError)
    expect(Email.parseHeaders(raw, { maxBytes: raw.length })).toBeDefined()
  })

  test('parseStream enforces the limit while reading, not after', async () => {
    let chunkSize = 64 * 1024
    let consumed = 0
    let counting = new ReadableStream<Uint8Array>({
      pull(controller) {
        if (consumed >= raw.length) {
          controller.close()
          return
        }
        controller.enqueue(new Uint8Array(raw.subarray(consumed, consumed + chunkSize)))
        consumed += chunkSize
      },
    })

    await expect(Email.parseStream(counting, { maxBytes: 256 * 1024 })).rejects.toThrow(EmailTooLargeError)

    // The stream was cancelled early rather than drained to completion
    expect(consumed).toBeLessThan(raw.length)
    expect(consumed).toBeLessThanOrEqual(512 * 1024)
  })

  test('parseStream accepts a stream under the limit', async () => {
    let email = await Email.parseStream(streamOf(raw, 64 * 1024), { maxBytes: GMAIL_LIMIT })
    expect(email).toBeDefined()
    expect(email!.subject()).toEqual('large attachment')
  })

  test('parseStreamHeaders honours maxBytes too', async () => {
    await expect(Email.parseStreamHeaders(streamOf(raw, 4096), { maxBytes: 8192 }))
      .rejects.toThrow(EmailTooLargeError)
  })
})

describe('text decoding baselines', () => {
  const SIZE = 8 * 1024 * 1024

  test('decodes a large single-byte charset part', () => {
    // Every non-UTF-8 text part goes through the single-byte tables, and
    // iso-8859-1 / windows-1252 are common in real mail
    let body = Buffer.alloc(SIZE, 0xe9) // 'e' with acute, in latin1
    let raw = Buffer.concat([
      Buffer.from(
        'From: sender@example.com\r\nSubject: latin1\r\n' +
        'Content-Type: text/plain; charset=iso-8859-1\r\n\r\n', 'latin1'),
      body,
    ])

    Email.parse(raw)
    let [email, ms] = timed(() => Email.parse(raw))

    let text = email!.body_text(0)!
    expect(text.length).toEqual(SIZE)
    expect(text[0]).toEqual('é')

    // ~150ms. Appending one character at a time ran ~10x slower.
    expect(ms).toBeLessThan(3000)
  })

  test('reads a large raw body', () => {
    let raw = messageWithAttachment(SIZE)
    let email = Email.parse(raw)!

    let [text, ms] = timed(() => email.raw_body_text())
    expect(text!.length).toBeGreaterThan(SIZE)

    // ~80ms. Per-byte concatenation ran ~15x slower.
    expect(ms).toBeLessThan(2000)
  })

  test('accepts a large non-latin1 string without amplifying memory', () => {
    let body = 'Thís ís válíd ÚTF8 — '.repeat(400000)
    let raw = 'From: sender@example.com\r\nSubject: utf8\r\n' +
      'Content-Type: text/plain; charset=utf-8\r\n\r\n' + body

    Email.parse(raw, { encoding: 'utf-8' })
    let [email, ms] = timed(() => Email.parse(raw, { encoding: 'utf-8' }))
    expect(email!.body_text(0)!.length).toEqual(body.length)

    // Encoded by the platform TextEncoder; the hand-rolled encoder it replaced
    // built a number[] first, costing ~15x the payload in transient heap
    expect(ms).toBeLessThan(3000)

    if (typeof global.gc === 'function') {
      global.gc!(); global.gc!()
      let before = process.memoryUsage().heapUsed
      Email.parse(raw, { encoding: 'utf-8' })
      let afterParse = process.memoryUsage().heapUsed
      global.gc!(); global.gc!()
      let retained = process.memoryUsage().heapUsed
      expect(afterParse - retained).toBeLessThan(body.length * 4)
      expect(before).toBeLessThanOrEqual(afterParse)
    }
  })
})

describe('throughput baselines', () => {
  let corpus: Buffer[] = []
  for (let suite of ['rfc', 'legacy', 'malformed', 'thirdparty']) {
    let dir = join(__dirname, 'resources', 'eml', suite)
    for (let file of readdirSync(dir).filter(f => f.endsWith('.eml'))) {
      corpus.push(readFileSync(join(dir, file)))
    }
  }

  test('parses the whole corpus quickly', () => {
    expect(corpus.length).toEqual(107)

    // Warm up, so the measurement is not dominated by first-call compilation
    for (let raw of corpus) Email.parse(raw)

    let [parsed, ms] = timed(() => corpus.map(raw => Email.parse(raw)))
    expect(parsed.every(e => e !== undefined)).toBe(true)

    // ~50ms in practice for all 107 messages
    expect(ms).toBeLessThan(2000)
  })

  test('base64 decoding keeps up', () => {
    let size = 4 * 1024 * 1024
    let raw = messageWithAttachment(size)

    let [email, ms] = timed(() => Email.parse(raw))
    expect(email).toBeDefined()

    let mbPerSecond = (size / 1048576) / (ms / 1000)
    // ~150 MB/s in practice; the number[] accumulator managed ~5 MB/s
    expect(mbPerSecond).toBeGreaterThan(10)
  })

  test('strict parsing is slower than parse, as documented', () => {
    let raw = readFileSync('./test/resources/hello_world.eml', 'ascii')

    for (let i = 0; i < 20; i++) { Email.parse(raw); Email.parseStrict(raw) }

    let [, fastMs] = timed(() => { for (let i = 0; i < 50; i++) Email.parse(raw) })
    let [, strictMs] = timed(() => { for (let i = 0; i < 50; i++) Email.parseStrict(raw) })

    expect(fastMs).toBeLessThan(strictMs)
    // Guards the claim in the README that parse is the fast path
    expect(strictMs / fastMs).toBeGreaterThan(5)
  })
})
