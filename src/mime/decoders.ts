/*
 * Base64, Quoted-Printable, RFC 2231 hex and RFC 2047 encoded-word decoders.
 *
 * Ported from stalwartlabs/mail-parser (src/decoders/*)
 * SPDX-FileCopyrightText: 2020 Stalwart Labs LLC <hello@stalw.art>
 * SPDX-License-Identifier: Apache-2.0 OR MIT
 */
import { charsetDecoder, decodeUtf8Lossy } from './charsets'
import { MessageStream, isAsciiWhitespace } from './stream'

/**
 * Sentinel offset returned by the MIME body decoders when the part could not
 * be decoded (invalid data, or the multipart boundary was never found).
 */
export const INVALID_OFFSET = -1

const CR = 0x0d
const LF = 0x0a

let hexMap = (() => {
  let map = new Int8Array(256).fill(-1)
  for (let i = 0; i <= 9; i++) map[0x30 + i] = i
  for (let i = 0; i < 6; i++) {
    map[0x41 + i] = 10 + i
    map[0x61 + i] = 10 + i
  }
  return map
})()

/**
 * Base64 lookup tables, one per input position. Values are pre-shifted so that
 * OR-ing four of them produces a little-endian u32 holding the three decoded
 * bytes, mirroring mail-parser's BASE64_MAP.
 */
const B64_INVALID = 0x01ffffff
let base64Map = (() => {
  let alphabet = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/'
  let maps = [0, 1, 2, 3].map(() => new Int32Array(256).fill(B64_INVALID))
  for (let i = 0; i < 64; i++) {
    let ch = alphabet.charCodeAt(i)
    maps[0][ch] = i << 2
    maps[1][ch] = (i >> 4) | ((i & 15) << 12)
    maps[2][ch] = ((i >> 2) << 8) | ((i & 3) << 22)
    maps[3][ch] = i << 16
  }
  return maps
})()

export let base64Val = (byteCount: number, ch: number): number => base64Map[byteCount][ch]

/**
 * A growable byte buffer.
 *
 * Backed by a `Uint8Array` that doubles on demand, rather than a `number[]`.
 * A plain array costs a tagged heap slot per byte, which on a large base64
 * attachment meant tens of megabytes of payload turning into hundreds of
 * megabytes of transient heap -- enough to be a denial-of-service vector on
 * memory-limited runtimes. See test/performance.test.ts.
 */
class ByteBuf {
  private buf: Uint8Array
  private len = 0

  constructor(capacity = 128) {
    this.buf = new Uint8Array(capacity)
  }

  private grow(needed: number): void {
    let capacity = this.buf.length
    while (capacity < needed) capacity *= 2
    let next = new Uint8Array(capacity)
    next.set(this.buf.subarray(0, this.len))
    this.buf = next
  }

  push(b: number): void {
    if (this.len === this.buf.length) this.grow(this.len + 1)
    this.buf[this.len++] = b
  }

  pushChunkBytes(chunk: number, n: number): void {
    if (this.len + n > this.buf.length) this.grow(this.len + n)
    for (let i = 0; i < n; i++) this.buf[this.len++] = (chunk >>> (8 * i)) & 0xff
  }

  // Mirrors Vec::truncate: only ever shrinks, out-of-range lengths are a no-op
  truncate(len: number): void { if (len >= 0 && len < this.len) this.len = len }

  get length(): number { return this.len }

  /** Returns an exact-size copy, so the spare capacity is not retained */
  toUint8Array(): Uint8Array { return this.buf.slice(0, this.len) }
}

/** Decodes a standalone base64 buffer; undefined when invalid */
export let base64Decode = (bytes: Uint8Array): Uint8Array | undefined => {
  let chunk = 0
  let byteCount = 0
  let buf = new ByteBuf()

  for (let i = 0; i < bytes.length; i++) {
    let ch = bytes[i]
    let val = base64Val(byteCount, ch)
    if (val < B64_INVALID) {
      byteCount = (byteCount + 1) & 3
      if (byteCount === 1) {
        chunk = val
      } else {
        chunk |= val
        if (byteCount === 0) buf.pushChunkBytes(chunk, 3)
      }
    } else if (ch === 0x3d /* = */) {
      if (byteCount === 1 || byteCount === 2) {
        buf.pushChunkBytes(chunk, 1)
        byteCount = 0
      } else if (byteCount === 3) {
        buf.pushChunkBytes(chunk, 2)
        byteCount = 0
      }
    } else if (!(ch === 0x20 || ch === 0x09 || ch === CR || ch === LF)) {
      return undefined
    }
  }

  return buf.toUint8Array()
}

/**
 * Decodes a base64 MIME body up to the given multipart boundary (empty for
 * none). Returns the end offset of the part (INVALID_OFFSET on failure) and
 * the decoded bytes.
 */
export let decodeBase64Mime = (stream: MessageStream, boundary: Uint8Array): [number, Uint8Array] => {
  let chunk = 0
  let byteCount = 0
  let buf = new ByteBuf()
  let lastCh = LF
  let beforeLastCh = 0
  let endPos = stream.offset()

  stream.checkpoint()

  let ch: number | undefined
  while ((ch = stream.next()) !== undefined) {
    let val = base64Val(byteCount, ch)

    if (val < B64_INVALID) {
      byteCount = (byteCount + 1) & 3
      if (byteCount === 1) {
        chunk = val
      } else {
        chunk |= val
        if (byteCount === 0) buf.pushChunkBytes(chunk, 3)
      }
    } else if (ch === 0x3d /* = */) {
      if (byteCount === 1 || byteCount === 2) {
        buf.pushChunkBytes(chunk, 1)
        byteCount = 0
      } else if (byteCount === 3) {
        buf.pushChunkBytes(chunk, 2)
        byteCount = 0
      } else if (byteCount !== 0) {
        stream.restore()
        return [INVALID_OFFSET, new Uint8Array(0)]
      }
    } else if (ch === LF) {
      endPos = lastCh === CR ? stream.offset() - 2 : stream.offset() - 1
    } else if (ch === 0x20 || ch === 0x09 || ch === CR) {
      // ignore
    } else if (ch === 0x2d /* - */) {
      if (lastCh === 0x2d) {
        if (boundary.length !== 0 && stream.trySkip(boundary)) {
          return [
            beforeLastCh === LF ? endPos : stream.offset() - boundary.length - 2,
            buf.toUint8Array(),
          ]
        } else {
          stream.restore()
          return [INVALID_OFFSET, new Uint8Array(0)]
        }
      }
    } else {
      stream.restore()
      return [INVALID_OFFSET, new Uint8Array(0)]
    }

    beforeLastCh = lastCh
    lastCh = ch
  }

  if (boundary.length === 0) {
    return [stream.offset(), buf.toUint8Array()]
  } else {
    stream.restore()
    return [INVALID_OFFSET, buf.toUint8Array()]
  }
}

/** Decodes a standalone quoted-printable buffer; undefined when invalid */
export let quotedPrintableDecode = (bytes: Uint8Array): Uint8Array | undefined => {
  let buf = new ByteBuf()
  let state: 0 | 1 | 2 = 0 // None | Eq | Hex1
  let hex1 = 0
  let wsCount = 0
  let crlf: number[] = [LF]

  for (let i = 0; i < bytes.length; i++) {
    let ch = bytes[i]
    if (ch === 0x3d /* = */) {
      if (state === 0) state = 1
      else return undefined
    } else if (ch === LF) {
      if (state === 1) {
        state = 0
      } else {
        if (wsCount > 0) buf.truncate(buf.length - wsCount)
        for (let j = 0; j < crlf.length; j++) buf.push(crlf[j])
      }
      wsCount = 0
    } else if (ch === CR) {
      crlf = [CR, LF]
    } else if (state === 0) {
      wsCount = isAsciiWhitespace(ch) ? wsCount + 1 : 0
      buf.push(ch)
    } else if (state === 1) {
      hex1 = hexMap[ch]
      if (hex1 !== -1) state = 2
      else if (!isAsciiWhitespace(ch)) return undefined
    } else {
      let hex2 = hexMap[ch]
      state = 0
      if (hex2 !== -1) {
        buf.push((hex1 << 4) | hex2)
        wsCount = 0
      } else {
        return undefined
      }
    }
  }

  return buf.toUint8Array()
}

/**
 * Decodes a quoted-printable MIME body up to the given multipart boundary
 * (empty for none). Returns the end offset of the part (INVALID_OFFSET on
 * failure) and the decoded bytes.
 */
export let decodeQuotedPrintableMime = (stream: MessageStream, boundary: Uint8Array): [number, Uint8Array] => {
  let buf = new ByteBuf()
  let state: 0 | 1 | 2 = 0 // None | Eq | Hex1
  let hex1 = 0
  let lastCh = 0
  let beforeLastCh = 0
  let wsCount = 0
  let endPos = stream.offset()
  let crlf: number[] = [LF]

  stream.checkpoint()

  let ch: number | undefined
  while ((ch = stream.next()) !== undefined) {
    if (ch === 0x3d /* = */) {
      if (state === 0) {
        state = 1
      } else {
        stream.restore()
        return [INVALID_OFFSET, new Uint8Array(0)]
      }
    } else if (ch === LF) {
      endPos = lastCh === CR ? stream.offset() - 2 : stream.offset() - 1
      if (state === 1) {
        state = 0
      } else {
        if (wsCount > 0) buf.truncate(buf.length - wsCount)
        for (let j = 0; j < crlf.length; j++) buf.push(crlf[j])
      }
      wsCount = 0
    } else if (ch === CR) {
      crlf = [CR, LF]
    } else if (ch === 0x2d /* - */ && boundary.length !== 0 && lastCh === 0x2d && stream.trySkip(boundary)) {
      if (beforeLastCh === LF) {
        buf.truncate(buf.length - (crlf.length + 1))
      } else {
        buf.truncate(buf.length - 1)
        endPos = stream.offset() - boundary.length - 2
      }
      return [endPos, buf.toUint8Array()]
    } else if (state === 0) {
      wsCount = isAsciiWhitespace(ch) ? wsCount + 1 : 0
      buf.push(ch)
    } else if (state === 1) {
      hex1 = hexMap[ch]
      if (hex1 !== -1) {
        state = 2
      } else if (!isAsciiWhitespace(ch)) {
        state = 0
        buf.push(0x3d)
        buf.push(ch)
        wsCount = 0
      }
    } else {
      let hex2 = hexMap[ch]
      state = 0
      if (hex2 !== -1) {
        buf.push((hex1 << 4) | hex2)
        wsCount = 0
      } else {
        buf.push(0x3d)
        buf.push(lastCh)
        buf.push(ch)
        wsCount = 0
      }
    }

    beforeLastCh = lastCh
    lastCh = ch
  }

  if (boundary.length === 0) {
    return [stream.offset(), buf.toUint8Array()]
  } else {
    stream.restore()
    return [INVALID_OFFSET, buf.toUint8Array()]
  }
}

/**
 * Reads a raw (unencoded) MIME body up to the given multipart boundary (empty
 * for none). Returns the end offset of the part (INVALID_OFFSET when the
 * boundary was never found) and the raw bytes.
 */
export let mimePart = (stream: MessageStream, boundary: Uint8Array): [number, Uint8Array] => {
  let lastCh = LF
  let beforeLastCh = 0
  let startPos = stream.offset()
  let endPos = stream.offset()

  stream.checkpoint()

  let ch: number | undefined
  while ((ch = stream.next()) !== undefined) {
    if (ch === LF) {
      endPos = lastCh === CR ? stream.offset() - 2 : stream.offset() - 1
    } else if (ch === 0x2d /* - */ && boundary.length !== 0 && lastCh === 0x2d && stream.trySkip(boundary)) {
      if (beforeLastCh !== LF) {
        endPos = stream.offset() - boundary.length - 2
      }
      return [endPos, stream.bytes(startPos, endPos)]
    }

    beforeLastCh = lastCh
    lastCh = ch
  }

  if (boundary.length === 0) {
    return [stream.offset(), stream.bytes(startPos, stream.len())]
  } else {
    stream.restore()
    return [INVALID_OFFSET, stream.bytes(startPos, stream.len())]
  }
}

/** RFC 2231 extended parameter value decoding (%XX hex) */
export let decodeHex = (src: Uint8Array): [boolean, Uint8Array] => {
  let state: 0 | 1 | 2 = 0 // None | Percent | Hex1
  let hex1 = 0
  let result = new ByteBuf()
  let success = true

  for (let i = 0; i < src.length; i++) {
    let ch = src[i]
    if (ch === 0x25 /* % */) {
      if (state === 0) {
        state = 1
      } else {
        success = false
        break
      }
    } else if (state === 0) {
      result.push(ch)
    } else if (state === 1) {
      hex1 = hexMap[ch]
      if (hex1 !== -1) {
        state = 2
      } else {
        success = false
        break
      }
    } else {
      let hex2 = hexMap[ch]
      state = 0
      if (hex2 !== -1) {
        result.push((hex1 << 4) | hex2)
      } else {
        success = false
        break
      }
    }
  }

  return [success, result.toUint8Array()]
}

/** Decodes the payload of a Q-encoded word, stopping at the closing "?=" */
export let decodeQuotedPrintableWord = (stream: MessageStream): Uint8Array | undefined => {
  let buf = new ByteBuf()
  let state: 0 | 1 | 2 = 0 // None | Eq | Hex1
  let hex1 = 0

  let ch: number | undefined
  while ((ch = stream.next()) !== undefined) {
    if (ch === 0x3d /* = */) {
      if (state === 0) state = 1
      else break
    } else if (ch === 0x3f /* ? */) {
      if (stream.peek() === 0x3d) {
        stream.next()
        return buf.toUint8Array()
      } else {
        buf.push(0x3f)
      }
    } else if (ch === LF) {
      let p = stream.peek()
      if (p === 0x20 || p === 0x09) {
        for (;;) {
          stream.next()
          if (!stream.peekNextIsSpace()) break
        }
      } else {
        break
      }
    } else if (ch === 0x5f /* _ */) {
      buf.push(0x20)
    } else if (ch === CR) {
      // ignore
    } else if (state === 0) {
      buf.push(ch)
    } else if (state === 1) {
      hex1 = hexMap[ch]
      if (hex1 === -1) break
      state = 2
    } else {
      let hex2 = hexMap[ch]
      if (hex2 === -1) break
      buf.push((hex1 << 4) | hex2)
      state = 0
    }
  }

  return undefined
}

/** Decodes the payload of a B-encoded word, stopping at the closing "?=" */
export let decodeBase64Word = (stream: MessageStream): Uint8Array | undefined => {
  let chunk = 0
  let byteCount = 0
  let buf = new ByteBuf()

  let ch: number | undefined
  while ((ch = stream.next()) !== undefined) {
    if (ch === 0x3d /* = */) {
      if (byteCount === 1 || byteCount === 2) {
        buf.pushChunkBytes(chunk, 1)
        byteCount = 0
      } else if (byteCount === 3) {
        buf.pushChunkBytes(chunk, 2)
        byteCount = 0
      } else if (byteCount !== 0) {
        break
      }
    } else if (ch === 0x3f /* ? */) {
      if (stream.next() === 0x3d) {
        return buf.toUint8Array()
      } else {
        break
      }
    } else if (ch === LF) {
      if (!stream.nextIsSpace()) break
    } else if (ch === 0x20 || ch === 0x09 || ch === CR) {
      // ignore
    } else {
      let val = base64Val(byteCount, ch)
      if (val < B64_INVALID) {
        byteCount = (byteCount + 1) & 3
        if (byteCount === 1) {
          chunk = val
        } else {
          chunk |= val
          if (byteCount === 0) buf.pushChunkBytes(chunk, 3)
        }
      } else {
        break
      }
    }
  }

  return undefined
}

/**
 * Decodes an RFC 2047 encoded word. The stream must be positioned right after
 * the leading "=" (i.e. at "?charset?enc?data?="). Returns undefined when the
 * word is malformed; the caller is expected to restore the stream.
 */
export let decodeRfc2047 = (stream: MessageStream): string | undefined => {
  let state: 0 | 1 | 2 | 3 = 0 // Init | Charset | Encoding | Data
  let charsetStart = 0
  let charsetEnd = 0
  let decodeFnc: ((stream: MessageStream) => Uint8Array | undefined) | undefined = undefined

  let ch: number | undefined
  while ((ch = stream.next()) !== undefined) {
    if (state === 0) {
      if (ch !== 0x3f /* ? */) return undefined
      state = 1
      charsetStart = stream.offset()
      charsetEnd = stream.offset()
    } else if (state === 1) {
      if (ch === 0x3f /* ? */) {
        if (charsetEnd === charsetStart) charsetEnd = stream.offset() - 1
        if (charsetEnd - charsetStart < 2) return undefined
        state = 2
      } else if (ch === 0x2a /* * */ && charsetEnd === charsetStart) {
        charsetEnd = stream.offset() - 1
      } else if (ch === LF) {
        return undefined
      }
    } else if (state === 2) {
      if (ch === 0x71 || ch === 0x51 /* q/Q */) decodeFnc = decodeQuotedPrintableWord
      else if (ch === 0x62 || ch === 0x42 /* b/B */) decodeFnc = decodeBase64Word
      else return undefined
      state = 3
    } else {
      if (ch !== 0x3f /* ? */) return undefined
      break
    }
  }

  if (decodeFnc === undefined) return undefined
  let bytes = decodeFnc(stream)
  if (bytes === undefined) return undefined

  let charset = ''
  for (let i = charsetStart; i < charsetEnd; i++) charset += String.fromCharCode(stream.data[i])
  let decoder = charsetDecoder(charset)
  return decoder !== undefined ? decoder(bytes) : decodeUtf8Lossy(bytes)
}
