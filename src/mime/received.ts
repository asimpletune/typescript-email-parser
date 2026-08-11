/*
 * Received header parsing (RFC5321 4.4).
 *
 * Ported from stalwartlabs/mail-parser (src/parsers/fields/received.rs)
 * SPDX-FileCopyrightText: 2020 Stalwart Labs LLC <hello@stalw.art>
 * SPDX-License-Identifier: Apache-2.0 OR MIT
 *
 * mail-parser classifies each token by a u128 hash built from the token's
 * lowercased alphanumeric bytes packed little-endian. That is exactly the
 * lowercased token text, so this port compares strings instead: the Rust
 * constant 0x727061 is the bytes 'a','p','r' and appears here as "apr".
 */
import { MessageStream } from './stream'
import { DateTime, Greeting, HeaderValue, Host, Protocol, Received, TlsVersion } from './types'

const LF = 0x0a

const enum T {
  BracketOpen, BracketClose, AngleOpen, AngleClose,
  ParenthesisOpen, ParenthesisClose, Semicolon, Colon, Equal, Slash, Quote, Comma,
  IpAddr, Integer, Text, Domain, Email,
  Month, Protocol, Greeting, TlsVersion, Cipher,
  By, For, From, Id, Via, With, Ident,
}

interface TokenData {
  token: T
  text: string
  comment_depth: number
  bracket_depth: number
  /** Set for IpAddr, Integer, Month, Protocol, Greeting and TlsVersion tokens */
  value?: any
}

let isSeparator = (token: T): boolean => {
  return token === T.BracketOpen || token === T.BracketClose ||
    token === T.AngleOpen || token === T.AngleClose ||
    token === T.ParenthesisOpen || token === T.ParenthesisClose ||
    token === T.Semicolon || token === T.Colon || token === T.Equal ||
    token === T.Slash || token === T.Quote || token === T.Comma
}

let simple = (token: T): TokenData => ({ token, text: '', comment_depth: 0, bracket_depth: 0 })

/** Token classification keyed by the lowercased token text */
let KEYWORDS: { [text: string]: { token: T, value?: any, alpha: number, digit: number, hex: number } } = {
  'apr': { token: T.Month, value: 4, alpha: 2, digit: 0, hex: 1 },
  'aug': { token: T.Month, value: 8, alpha: 2, digit: 0, hex: 1 },
  'dec': { token: T.Month, value: 12, alpha: 0, digit: 0, hex: 3 },
  'feb': { token: T.Month, value: 2, alpha: 0, digit: 0, hex: 3 },
  'jan': { token: T.Month, value: 1, alpha: 2, digit: 0, hex: 1 },
  'jul': { token: T.Month, value: 7, alpha: 3, digit: 0, hex: 0 },
  'jun': { token: T.Month, value: 6, alpha: 3, digit: 0, hex: 0 },
  'mar': { token: T.Month, value: 3, alpha: 2, digit: 0, hex: 1 },
  'may': { token: T.Month, value: 5, alpha: 2, digit: 0, hex: 1 },
  'nov': { token: T.Month, value: 11, alpha: 3, digit: 0, hex: 0 },
  'oct': { token: T.Month, value: 10, alpha: 2, digit: 0, hex: 1 },
  'sep': { token: T.Month, value: 9, alpha: 2, digit: 0, hex: 1 },

  'by': { token: T.By, alpha: 1, digit: 0, hex: 1 },
  'for': { token: T.For, alpha: 2, digit: 0, hex: 1 },
  'from': { token: T.From, alpha: 3, digit: 0, hex: 1 },
  'id': { token: T.Id, alpha: 1, digit: 0, hex: 1 },
  'via': { token: T.Via, alpha: 2, digit: 0, hex: 1 },
  'with': { token: T.With, alpha: 4, digit: 0, hex: 0 },
  'ident': { token: T.Ident, alpha: 3, digit: 0, hex: 2 },

  'ehlo': { token: T.Greeting, value: 'Ehlo', alpha: 3, digit: 0, hex: 1 },
  'helo': { token: T.Greeting, value: 'Helo', alpha: 3, digit: 0, hex: 1 },
  'lhlo': { token: T.Greeting, value: 'Lhlo', alpha: 4, digit: 0, hex: 0 },

  'smtp': { token: T.Protocol, value: 'SMTP', alpha: 4, digit: 0, hex: 0 },
  'bsmtp': { token: T.Protocol, value: 'SMTP', alpha: 4, digit: 0, hex: 1 },
  'smtpd': { token: T.Protocol, value: 'SMTP', alpha: 4, digit: 0, hex: 1 },
  'smtpsvc': { token: T.Protocol, value: 'SMTP', alpha: 6, digit: 0, hex: 1 },
  'localbsmtp': { token: T.Protocol, value: 'SMTP', alpha: 7, digit: 0, hex: 3 },
  'esmtp': { token: T.Protocol, value: 'ESMTP', alpha: 4, digit: 0, hex: 1 },
  'localesmtp': { token: T.Protocol, value: 'ESMTP', alpha: 7, digit: 0, hex: 3 },
  'esmtpa': { token: T.Protocol, value: 'ESMTPA', alpha: 4, digit: 0, hex: 2 },
  'asmtp': { token: T.Protocol, value: 'ESMTPA', alpha: 4, digit: 0, hex: 1 },
  'esmtps': { token: T.Protocol, value: 'ESMTPS', alpha: 5, digit: 0, hex: 1 },
  'localesmtps': { token: T.Protocol, value: 'ESMTPS', alpha: 8, digit: 0, hex: 3 },
  'esmtptls': { token: T.Protocol, value: 'ESMTPS', alpha: 7, digit: 0, hex: 1 },
  'esmtpsa': { token: T.Protocol, value: 'ESMTPSA', alpha: 5, digit: 0, hex: 2 },
  'lmtp': { token: T.Protocol, value: 'LMTP', alpha: 4, digit: 0, hex: 0 },
  'lsmtp': { token: T.Protocol, value: 'LMTP', alpha: 5, digit: 0, hex: 0 },
  'lmtpa': { token: T.Protocol, value: 'LMTPA', alpha: 4, digit: 0, hex: 1 },
  'lmtps': { token: T.Protocol, value: 'LMTPS', alpha: 5, digit: 0, hex: 0 },
  'lmtpsa': { token: T.Protocol, value: 'LMTPSA', alpha: 5, digit: 0, hex: 1 },
  'mms': { token: T.Protocol, value: 'MMS', alpha: 3, digit: 0, hex: 0 },
  'http': { token: T.Protocol, value: 'HTTP', alpha: 4, digit: 0, hex: 0 },
  'httprest': { token: T.Protocol, value: 'HTTP', alpha: 7, digit: 0, hex: 1 },
  'httpu': { token: T.Protocol, value: 'HTTP', alpha: 5, digit: 0, hex: 0 },
  'https': { token: T.Protocol, value: 'HTTPS', alpha: 5, digit: 0, hex: 0 },
  'imap': { token: T.Protocol, value: 'IMAP', alpha: 3, digit: 0, hex: 1 },
  'pop3': { token: T.Protocol, value: 'POP3', alpha: 3, digit: 1, hex: 0 },
  'local': { token: T.Protocol, value: 'Local', alpha: 3, digit: 0, hex: 2 },
  'socket': { token: T.Protocol, value: 'Local', alpha: 4, digit: 0, hex: 2 },
  'stdin': { token: T.Protocol, value: 'Local', alpha: 4, digit: 0, hex: 1 },
  'utf8smtp': { token: T.Protocol, value: 'UTF8SMTP', alpha: 6, digit: 1, hex: 1 },
  'utf8smtpa': { token: T.Protocol, value: 'UTF8SMTPA', alpha: 6, digit: 1, hex: 2 },
  'utf8smtps': { token: T.Protocol, value: 'UTF8SMTPS', alpha: 7, digit: 1, hex: 1 },
  'utf8smtpsa': { token: T.Protocol, value: 'UTF8SMTPSA', alpha: 7, digit: 1, hex: 2 },
  'utf8lmtp': { token: T.Protocol, value: 'UTF8LMTP', alpha: 6, digit: 1, hex: 1 },
  'utf8lmtpa': { token: T.Protocol, value: 'UTF8LMTPA', alpha: 6, digit: 1, hex: 2 },
  'utf8lmtps': { token: T.Protocol, value: 'UTF8LMTPS', alpha: 7, digit: 1, hex: 1 },
  'utf8lmtpsa': { token: T.Protocol, value: 'UTF8LMTPSA', alpha: 7, digit: 1, hex: 2 },
}

/**
 * TLS version keywords. These arms allow arbitrary dot/other/minus counts in
 * the Rust tuple patterns, so they are matched by text alone.
 */
let TLS_KEYWORDS: { [text: string]: { value: TlsVersion, alpha: number, digit: number, hex: number } } = {
  'tls10': { value: 'TLSv1_0', alpha: 3, digit: 2, hex: 0 },
  'tls11': { value: 'TLSv1_1', alpha: 3, digit: 2, hex: 0 },
  'tls12': { value: 'TLSv1_2', alpha: 3, digit: 2, hex: 0 },
  'tls13': { value: 'TLSv1_3', alpha: 3, digit: 2, hex: 0 },
  'tlsv10': { value: 'TLSv1_0', alpha: 4, digit: 2, hex: 0 },
  'tlsv11': { value: 'TLSv1_1', alpha: 4, digit: 2, hex: 0 },
  'tlsv12': { value: 'TLSv1_2', alpha: 4, digit: 2, hex: 0 },
  'tlsv13': { value: 'TLSv1_3', alpha: 4, digit: 2, hex: 0 },
  'ssl2': { value: 'SSLv2', alpha: 3, digit: 1, hex: 0 },
  'ssl3': { value: 'SSLv3', alpha: 3, digit: 1, hex: 0 },
  'sslv2': { value: 'SSLv2', alpha: 4, digit: 1, hex: 0 },
  'sslv3': { value: 'SSLv3', alpha: 4, digit: 1, hex: 0 },
  'tls1': { value: 'TLSv1_0', alpha: 3, digit: 1, hex: 0 },
  'tlsv1': { value: 'TLSv1_0', alpha: 4, digit: 1, hex: 0 },
  'dtlsv10': { value: 'DTLSv1_0', alpha: 4, digit: 2, hex: 1 },
  'dtlsv12': { value: 'DTLSv1_2', alpha: 4, digit: 2, hex: 1 },
  'dtlsv13': { value: 'DTLSv1_3', alpha: 4, digit: 2, hex: 1 },
  'dtls10': { value: 'DTLSv1_0', alpha: 3, digit: 2, hex: 1 },
  'dtls12': { value: 'DTLSv1_2', alpha: 3, digit: 2, hex: 1 },
  'dtls13': { value: 'DTLSv1_3', alpha: 3, digit: 2, hex: 1 },
}

/** Cipher-suite name prefixes (the low 3 bytes of mail-parser's hash) */
let CIPHER_PREFIXES = ['rsa', 'ecd', 'dhe', 'psk', 'srp', 'aes', 'des', 'tls']

let parseIpv4 = (text: string): string | undefined => {
  let parts = text.split('.')
  if (parts.length !== 4) return undefined
  for (let part of parts) {
    if (!/^[0-9]{1,3}$/.test(part)) return undefined
    // Rust's Ipv4Addr rejects leading zeros and values above 255
    if (part.length > 1 && part[0] === '0') return undefined
    if (parseInt(part, 10) > 255) return undefined
  }
  return parts.map(p => parseInt(p, 10)).join('.')
}

/**
 * Parses an IPv6 address and returns it in the compressed form Rust's
 * `Ipv6Addr` Display produces, so serialized output matches mail-parser.
 */
let parseIpv6 = (text: string): string | undefined => {
  let groups: number[] = []
  let doubleColon = -1
  let parts = text.split(':')

  // "::" produces empty strings; a leading or trailing "::" produces two
  if (text.indexOf(':::') !== -1) return undefined

  for (let i = 0; i < parts.length; i++) {
    let part = parts[i]
    if (part === '') {
      if (i === 0 || i === parts.length - 1) {
        // Leading/trailing "::" -- the neighbouring empty string marks it
        if (i === 0 && parts[1] !== '') return undefined
        if (i === parts.length - 1 && parts[parts.length - 2] !== '') return undefined
        continue
      }
      if (doubleColon !== -1) return undefined
      doubleColon = groups.length
      continue
    }
    if (part.indexOf('.') !== -1) {
      // Embedded IPv4 tail
      let v4 = parseIpv4(part)
      if (v4 === undefined || i !== parts.length - 1) return undefined
      let octets = v4.split('.').map(o => parseInt(o, 10))
      groups.push((octets[0] << 8) | octets[1])
      groups.push((octets[2] << 8) | octets[3])
      continue
    }
    if (!/^[0-9a-fA-F]{1,4}$/.test(part)) return undefined
    groups.push(parseInt(part, 16))
  }

  if (doubleColon !== -1) {
    if (groups.length >= 8) return undefined
    let fill = new Array(8 - groups.length).fill(0)
    groups = groups.slice(0, doubleColon).concat(fill, groups.slice(doubleColon))
  }
  if (groups.length !== 8) return undefined

  // Rust's Display special-cases IPv4-mapped addresses as ::ffff:a.b.c.d
  if (groups[0] === 0 && groups[1] === 0 && groups[2] === 0 && groups[3] === 0 &&
    groups[4] === 0 && groups[5] === 0xffff) {
    let a = groups[6] >> 8, b = groups[6] & 0xff
    let c = groups[7] >> 8, d = groups[7] & 0xff
    return `::ffff:${a}.${b}.${c}.${d}`
  }

  // Rust's Display: longest run of >=2 zero groups is elided
  let bestStart = -1, bestLen = 0, curStart = -1, curLen = 0
  for (let i = 0; i < 8; i++) {
    if (groups[i] === 0) {
      if (curStart === -1) curStart = i
      curLen++
      if (curLen > bestLen) { bestLen = curLen; bestStart = curStart }
    } else {
      curStart = -1
      curLen = 0
    }
  }

  let hex = groups.map(g => g.toString(16))
  if (bestLen < 2) return hex.join(':')
  return hex.slice(0, bestStart).join(':') + '::' + hex.slice(bestStart + bestLen).join(':')
}

class Tokenizer {
  private stream: MessageStream
  private nextToken: TokenData | undefined = undefined
  private eof = false
  private inQuote = false
  private bracketDepth = 0
  private commentDepth = 0
  private inDate = false
  private peeked: TokenData | undefined = undefined

  constructor(stream: MessageStream) {
    this.stream = stream
  }

  peek(): TokenData | undefined {
    if (this.peeked === undefined) this.peeked = this.readNext()
    return this.peeked
  }

  next(): TokenData | undefined {
    if (this.peeked !== undefined) {
      let token = this.peeked
      this.peeked = undefined
      return token
    }
    return this.readNext()
  }

  private readNext(): TokenData | undefined {
    if (this.nextToken !== undefined) {
      let token = this.nextToken
      this.nextToken = undefined
      return token
    }
    if (this.eof) return undefined

    let nAlpha = 0, nDigit = 0, nHex = 0, nDot = 0, nAt = 0, nOther = 0
    let nColon = 0, nPlus = 0, nMinus = 0, nUtf = 0
    let nUppercase = 0, nUnderscore = 0
    let nTotal = 0
    let hash = ''

    // Depths are snapshotted before scanning: a delimiter consumed while
    // reading this token changes the depth of the *next* token, not this one.
    let commentDepth = this.commentDepth
    let bracketDepth = this.bracketDepth

    let startPos = this.stream.offset()

    let ch: number | undefined
    while ((ch = this.stream.next()) !== undefined) {
      if (ch >= 0x30 && ch <= 0x39 /* 0-9 */) {
        nDigit += 1
        if (hash.length < 16) hash += String.fromCharCode(ch)
      } else if (ch >= 0x61 && ch <= 0x66 /* a-f */) {
        nHex += 1
        if (hash.length < 16) hash += String.fromCharCode(ch)
      } else if (ch >= 0x67 && ch <= 0x7a /* g-z */) {
        nAlpha += 1
        if (hash.length < 16) hash += String.fromCharCode(ch)
      } else if (ch >= 0x41 && ch <= 0x46 /* A-F */) {
        nHex += 1
        nUppercase += 1
        if (hash.length < 16) hash += String.fromCharCode(ch + 32)
      } else if (ch >= 0x47 && ch <= 0x5a /* G-Z */) {
        nAlpha += 1
        nUppercase += 1
        if (hash.length < 16) hash += String.fromCharCode(ch + 32)
      } else if (ch === 0x40 /* @ */) {
        nAt += 1
      } else if (ch === 0x2e /* . */) {
        nDot += 1
      } else if (ch === 0x2b /* + */) {
        nPlus += 1
      } else if (ch === 0x2d /* - */) {
        nMinus += 1
      } else if (ch === LF) {
        if (!this.stream.tryNextIsSpace()) {
          this.eof = true
          break
        } else if (nTotal > 0) {
          break
        } else {
          startPos = this.stream.offset()
        }
      } else if (ch === 0x28 /* ( */) {
        if (!this.inQuote) this.commentDepth += 1
        this.nextToken = simple(T.ParenthesisOpen)
        break
      } else if (ch === 0x29 /* ) */) {
        if (!this.inQuote) this.commentDepth = Math.max(0, this.commentDepth - 1)
        this.nextToken = simple(T.ParenthesisClose)
        break
      } else if (ch === 0x3c /* < */) {
        this.nextToken = simple(T.AngleOpen)
        break
      } else if (ch === 0x3e /* > */) {
        this.nextToken = simple(T.AngleClose)
        break
      } else if (ch === 0x5b /* [ */) {
        // Mirrors mail-parser, which derives bracket depth from comment depth here
        if (!this.inQuote) this.bracketDepth = this.commentDepth + 1
        this.nextToken = simple(T.BracketOpen)
        break
      } else if (ch === 0x5d /* ] */) {
        if (!this.inQuote) this.bracketDepth = Math.max(0, this.commentDepth - 1)
        this.nextToken = simple(T.BracketClose)
        break
      } else if (ch === 0x3a /* : */) {
        // The current token might be an IPv6 address
        if (this.inDate || nAt > 0 || nDot > 0 || nAlpha > 0 || nOther > 0 ||
          nPlus > 0 || nMinus > 0 || nUtf > 0 || nColon === 7) {
          this.nextToken = simple(T.Colon)
          break
        } else {
          nColon += 1
        }
      } else if (ch === 0x3d /* = */) {
        this.nextToken = simple(T.Equal)
        break
      } else if (ch === 0x3b /* ; */) {
        if (this.commentDepth === 0) this.inDate = true
        this.nextToken = simple(T.Semicolon)
        break
      } else if (ch === 0x2f /* / */) {
        this.nextToken = simple(T.Slash)
        break
      } else if (ch === 0x22 /* " */) {
        this.inQuote = !this.inQuote
        this.nextToken = simple(T.Quote)
        break
      } else if (ch === 0x2c /* , */) {
        this.nextToken = simple(T.Comma)
        break
      } else if (ch === 0x20 || ch === 0x09 || ch === 0x0d /* space, tab, CR */) {
        if (nTotal > 0) break
        startPos += 1
        continue
      } else if (ch >= 0x7f) {
        nUtf += 1
      } else if (ch === 0x5f /* _ */) {
        nUnderscore += 1
        nOther += 1
      } else {
        nOther += 1
      }

      nTotal += 1
    }

    if (nTotal === 0) {
      let token = this.nextToken
      this.nextToken = undefined
      return token
    }

    let text = decodeTokenText(this.stream, startPos, this.stream.offset() - 1)
    let token = classify(
      text, hash, nAlpha, nDigit, nHex, nDot, nAt, nOther,
      nColon, nPlus, nMinus, nUtf, nTotal, nUppercase, nUnderscore
    )

    return { token: token.token, value: token.value, text, comment_depth: commentDepth, bracket_depth: bracketDepth }
  }
}

let decodeTokenText = (stream: MessageStream, start: number, end: number): string => {
  let bytes = stream.bytes(start, Math.max(start, end))
  let text = ''
  for (let i = 0; i < bytes.length; i++) text += String.fromCharCode(bytes[i])
  return text
}

/** Classifies a token from its character-class counts, mirroring the Rust tuple match */
let classify = (
  text: string, hash: string,
  nAlpha: number, nDigit: number, nHex: number, nDot: number, nAt: number, nOther: number,
  nColon: number, nPlus: number, nMinus: number, nUtf: number,
  nTotal: number, nUppercase: number, nUnderscore: number
): { token: T, value?: any } => {
  // IPv4
  if (nAlpha === 0 && nDigit >= 4 && nDigit <= 12 && nHex === 0 && nDot === 3 && nAt === 0 &&
    nOther === 0 && nColon === 0 && nPlus === 0 && nMinus === 0 && nUtf === 0) {
    let ip = parseIpv4(text)
    return ip !== undefined ? { token: T.IpAddr, value: ip } : { token: T.Text }
  }

  // IPv6
  if ((nAlpha === 0 && nHex >= 1 && nHex <= 32 && nDot === 0 && nAt === 0 && nOther === 0 &&
    nColon >= 2 && nPlus === 0 && nMinus === 0 && nUtf === 0) ||
    (nAlpha === 0 && nDigit >= 1 && nDigit <= 32 && nDot === 0 && nAt === 0 && nOther === 0 &&
      nColon >= 2 && nPlus === 0 && nMinus === 0 && nUtf === 0) ||
    (nAlpha === 0 && nDigit >= 4 && nDigit <= 12 && nHex === 4 && nDot === 3 && nAt === 0 &&
      nOther === 0 && nColon === 3 && nPlus === 0 && nMinus === 0 && nUtf === 0)) {
    let ip = parseIpv6(text)
    return ip !== undefined ? { token: T.IpAddr, value: ip } : { token: T.Text }
  }

  // Integer
  if (nAlpha === 0 && nDigit >= 1 && nHex === 0 && nDot === 0 && nAt === 0 && nOther === 0 &&
    nColon === 0 && nUtf === 0 &&
    ((nPlus === 0 && nMinus === 0) || (nPlus === 0 && nMinus === 1) || (nPlus === 1 && nMinus === 0))) {
    let num = parseInt(text, 10)
    return !isNaN(num) ? { token: T.Integer, value: num } : { token: T.Text }
  }

  // E-mail address
  if ((nAlpha >= 1 && nAt === 1) || (nHex >= 1 && nAt === 1)) {
    return { token: T.Email }
  }

  // Keyword lookups, gated on the same character-class counts the Rust arms use
  let kw = KEYWORDS[hash]
  if (kw !== undefined && nAlpha === kw.alpha && nDigit === kw.digit && nHex === kw.hex &&
    nDot === 0 && nAt === 0 && nOther === 0 && nColon === 0 && nPlus === 0 && nUtf === 0 &&
    (nMinus === 0 || hash === 'localesmtp' || hash === 'localesmtps' || hash === 'localbsmtp' || hash === 'esmtptls')) {
    return { token: kw.token, value: kw.value }
  }

  let tls = TLS_KEYWORDS[hash]
  if (tls !== undefined && nAlpha === tls.alpha && nDigit === tls.digit && nHex === tls.hex &&
    nAt === 0 && nColon === 0 && nPlus === 0 && nUtf === 0 &&
    // the ssl*/tls1/tlsv1 arms additionally require no dots, others allow them
    (hash === 'ssl2' || hash === 'ssl3' || hash === 'sslv2' || hash === 'sslv3' ||
      hash === 'tls1' || hash === 'tlsv1'
      ? nDot === 0 && nOther === 0 && nMinus === 0
      : hash.charAt(0) === 'd' || hash.length === 6 ? nMinus === 0 : true)) {
    return { token: T.TlsVersion, value: tls.value }
  }

  // Domain name
  if (((nAlpha >= 1 || nHex >= 1) && nDot >= 1) && nAt === 0 && nOther === 0 && nColon === 0 && nPlus === 0) {
    return { token: T.Domain }
  }

  // Cipher suite
  if (nAlpha + nHex === nUppercase && nTotal > 6 && (nUnderscore > 0 || nMinus > 0) &&
    nDigit > 0 && nDot === 0 && nAt === 0 && nPlus === 0 &&
    (nOther === 0 || nOther === nUnderscore) && nColon === 0 && nUtf === 0 &&
    CIPHER_PREFIXES.indexOf(hash.substring(0, 3)) !== -1) {
    return { token: T.Cipher }
  }

  return { token: T.Text }
}

/** Parses a Received header into its structured fields */
export let parseReceived = (stream: MessageStream): HeaderValue => {
  let tokenizer = new Tokenizer(stream)
  let received = new Received()

  const NONE = Number.MAX_SAFE_INTEGER
  let state: 'from' | 'by' | 'for' | 'id' | 'with' | 'via' | 'date' | 'none' = 'none'
  let date = [NONE, NONE, NONE, NONE, NONE, NONE, NONE]
  let datePart = 0

  let hostOf = (text: string): Host => ({ kind: 'name', value: text })

  let token: TokenData | undefined
  while ((token = tokenizer.next()) !== undefined) {
    if (token.token === T.From && received.from === undefined) {
      let peeked: TokenData | undefined
      while ((peeked = tokenizer.peek()) !== undefined) {
        if (peeked.token === T.BracketOpen) {
          tokenizer.next()
        } else if (peeked.token === T.IpAddr) {
          tokenizer.next()
          received.from = { kind: 'ip', value: peeked.value }
          break
        } else {
          if (!isSeparator(peeked.token)) received.from = hostOf(tokenizer.next()!.text)
          break
        }
      }
      state = 'from'
    } else if (token.token === T.By && token.comment_depth === 0) {
      let peeked: TokenData | undefined
      while ((peeked = tokenizer.peek()) !== undefined) {
        if (peeked.token === T.BracketOpen || peeked.token === T.AngleOpen) {
          tokenizer.next()
        } else if (peeked.token === T.IpAddr) {
          tokenizer.next()
          received.by = { kind: 'ip', value: peeked.value }
          break
        } else {
          if (!isSeparator(peeked.token)) received.by = hostOf(tokenizer.next()!.text)
          break
        }
      }
      state = 'by'
    } else if (token.token === T.For && token.comment_depth === 0) {
      let peeked: TokenData | undefined
      while ((peeked = tokenizer.peek()) !== undefined) {
        if (peeked.token === T.Equal || peeked.token === T.AngleOpen) {
          tokenizer.next()
        } else if (peeked.token === T.Email) {
          received.for_ = tokenizer.next()!.text
          break
        } else {
          break
        }
      }
      state = 'for'
    } else if (token.token === T.Semicolon && token.comment_depth === 0) {
      state = 'date'
    } else if (token.token === T.Id && token.comment_depth === 0) {
      let peeked: TokenData | undefined
      while ((peeked = tokenizer.peek()) !== undefined) {
        if (peeked.token === T.Equal || peeked.token === T.AngleOpen ||
          peeked.token === T.BracketOpen || peeked.token === T.Colon) {
          tokenizer.next()
        } else {
          if (!isSeparator(peeked.token)) received.id = tokenizer.next()!.text
          break
        }
      }
      state = 'id'
    } else if (token.token === T.With && token.comment_depth === 0) {
      let peeked: TokenData | undefined
      while ((peeked = tokenizer.peek()) !== undefined) {
        if (peeked.token === T.Protocol) {
          tokenizer.next()
          received.with = peeked.value as Protocol
          break
        } else if (peeked.token === T.Semicolon || peeked.token === T.TlsVersion ||
          peeked.token === T.By || peeked.token === T.For || peeked.token === T.From ||
          peeked.token === T.Id || peeked.token === T.Via || peeked.token === T.With) {
          break
        } else {
          tokenizer.next()
        }
      }
      state = 'with'
    } else if (token.token === T.Via && token.comment_depth === 0) {
      let peeked: TokenData | undefined
      while ((peeked = tokenizer.peek()) !== undefined) {
        if (peeked.token === T.Equal) {
          tokenizer.next()
        } else {
          if (!isSeparator(peeked.token)) received.via = tokenizer.next()!.text
          break
        }
      }
      state = 'via'
    } else if (token.token === T.Ident && token.comment_depth > 0) {
      let peeked: TokenData | undefined
      while ((peeked = tokenizer.peek()) !== undefined) {
        if (peeked.token === T.Equal || peeked.token === T.AngleOpen ||
          peeked.token === T.BracketOpen || peeked.token === T.Colon) {
          tokenizer.next()
        } else {
          if (!isSeparator(peeked.token)) received.ident = tokenizer.next()!.text
          break
        }
      }
    } else if (token.token === T.Greeting && state === 'from' && token.comment_depth > 0) {
      received.helo_cmd = token.value as Greeting
      let peeked: TokenData | undefined
      while ((peeked = tokenizer.peek()) !== undefined) {
        if (peeked.token === T.Equal || peeked.token === T.BracketOpen || peeked.token === T.Colon) {
          tokenizer.next()
        } else if (peeked.token === T.IpAddr) {
          tokenizer.next()
          received.helo = { kind: 'ip', value: peeked.value }
          break
        } else {
          if (!isSeparator(peeked.token)) received.helo = hostOf(tokenizer.next()!.text)
          break
        }
      }
    } else if (token.token === T.IpAddr && state === 'from' &&
      (token.bracket_depth > 0 || (token.comment_depth > 0 && received.from_ip === undefined))) {
      received.from_ip = token.value
    } else if (token.token === T.Domain && state === 'from' && token.comment_depth > 0) {
      received.from_iprev = token.text
    } else if (token.token === T.Email && state === 'from') {
      received.ident = token.text.charAt(token.text.length - 1) === '@'
        ? token.text.substring(0, token.text.length - 1)
        : token.text
    } else if (token.token === T.Integer && state === 'date') {
      if (datePart < 7) date[datePart++] = token.value
    } else if (token.token === T.Month && state === 'date') {
      if (datePart < 7) date[datePart++] = token.value
    } else if (token.token === T.Cipher && (token.comment_depth > 0 || received.tls_cipher === undefined)) {
      received.tls_cipher = token.text
    } else if (token.token === T.TlsVersion && token.comment_depth > 0 && received.tls_version === undefined) {
      received.tls_version = token.value as TlsVersion
    }
  }

  if (date[5] !== NONE) {
    let tz = 0
    let isPlus = false
    if (date[6] !== NONE) {
      isPlus = date[6] >= 0
      tz = Math.abs(date[6])
    }
    // The date parts come from arbitrary integers in the header, and
    // mail-parser narrows them with `as u16` / `as u8`, which wraps rather
    // than saturating: a stray "2003" in the seconds slot becomes 211.
    let u16 = (n: number) => n & 0xffff
    let u8 = (n: number) => n & 0xff
    received.date = new DateTime(
      u16(date[2] >= 1 && date[2] <= 99 ? date[2] + 1900 : date[2]),
      u8(date[1]), u8(date[0]), u8(date[3]), u8(date[4]), u8(date[5]),
      !isPlus, u8(Math.floor(tz / 100)), u8(tz % 100)
    )
  }

  let hasAny = received.from !== undefined || received.from_ip !== undefined ||
    received.from_iprev !== undefined || received.by !== undefined ||
    received.for_ !== undefined || received.with !== undefined ||
    received.tls_version !== undefined || received.tls_cipher !== undefined ||
    received.id !== undefined || received.ident !== undefined ||
    received.helo !== undefined || received.helo_cmd !== undefined ||
    received.via !== undefined || received.date !== undefined

  return hasAny ? { kind: 'received', value: received } : { kind: 'empty' }
}
