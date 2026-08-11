/*
 * MIME message types: Email, EmailPart, PartType and header values.
 *
 * The API mirrors stalwartlabs/mail-parser (src/lib.rs, src/core/*)
 * SPDX-FileCopyrightText: 2020 Stalwart Labs LLC <hello@stalw.art>
 * SPDX-License-Identifier: Apache-2.0 OR MIT
 */
import { htmlToText, textToHtml } from './html'
import type { ByteStream, ParseOptions } from './parser'

/** Unique ID representing a MIME part within a message (index into Email.parts) */
export type EmailPartId = number

/**
 * Canonical (snake_case) ids for well-known header names, keyed by their
 * lowercase wire form. Unknown headers keep their original spelling.
 */
export let knownHeaders: { [lower: string]: string } = {
  'arc-authentication-results': 'arc_authentication_results',
  'arc-seal': 'arc_seal',
  'arc-message-signature': 'arc_message_signature',
  'bcc': 'bcc',
  'cc': 'cc',
  'comments': 'comments',
  'content-description': 'content_description',
  'content-disposition': 'content_disposition',
  'content-id': 'content_id',
  'content-language': 'content_language',
  'content-location': 'content_location',
  'content-transfer-encoding': 'content_transfer_encoding',
  'content-type': 'content_type',
  'date': 'date',
  'dkim-signature': 'dkim_signature',
  'dkim2-signature': 'dkim2_signature',
  'from': 'from',
  'in-reply-to': 'in_reply_to',
  'keywords': 'keywords',
  'list-archive': 'list_archive',
  'list-help': 'list_help',
  'list-id': 'list_id',
  'list-owner': 'list_owner',
  'list-post': 'list_post',
  'list-subscribe': 'list_subscribe',
  'list-unsubscribe': 'list_unsubscribe',
  'message-id': 'message_id',
  'message-instance': 'message_instance',
  'mime-version': 'mime_version',
  'received': 'received',
  'references': 'references',
  'reply-to': 'reply_to',
  'resent-bcc': 'resent_bcc',
  'resent-cc': 'resent_cc',
  'resent-date': 'resent_date',
  'resent-from': 'resent_from',
  'resent-message-id': 'resent_message_id',
  'resent-sender': 'resent_sender',
  'resent-to': 'resent_to',
  'return-path': 'return_path',
  'sender': 'sender',
  'subject': 'subject',
  'to': 'to',
}

let knownIds = (() => {
  let ids: { [id: string]: true } = {}
  for (let key in knownHeaders) ids[knownHeaders[key]] = true
  return ids
})()

/**
 * Resolves a user-supplied header name ('Content-Type' or 'content_type') to
 * the form stored in Header.name for lookups. Unknown names are kept as-is
 * and compared ASCII-case-insensitively, as mail-parser does.
 */
export let resolveHeaderName = (name: string): string => {
  let lower = name.toLowerCase()
  if (Object.prototype.hasOwnProperty.call(knownHeaders, lower)) return knownHeaders[lower]
  if (Object.prototype.hasOwnProperty.call(knownIds, lower)) return lower
  return name
}

let headerNameMatches = (stored: string, resolved: string): boolean => {
  if (stored === resolved) return true
  // Unknown header names compare case-insensitively
  return !Object.prototype.hasOwnProperty.call(knownIds, resolved) &&
    stored.toLowerCase() === resolved.toLowerCase()
}

const DOW = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat']
const MONTH_NAME = [
  'Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec',
]

let pad = (n: number, width: number): string => {
  let s = String(Math.abs(n))
  while (s.length < width) s = '0' + s
  return s
}

/**
 * An RFC5322 datetime, stored as numbers so it can be converted without
 * reparsing.
 *
 * This type is shared with the strict RFC5322 layer, so `email.orig_date` and
 * `message.date()` produce the same objects.
 */
export class DateTime {
  year: number
  month: number
  day: number
  hour: number
  minute: number
  second: number
  /** True when the timezone offset is behind GMT (i.e. written as `-HHMM`) */
  tz_before_gmt: boolean
  tz_hour: number
  tz_minute: number

  constructor(
    year = 0, month = 0, day = 0, hour = 0, minute = 0, second = 0,
    tz_before_gmt = false, tz_hour = 0, tz_minute = 0
  ) {
    this.year = year
    this.month = month
    this.day = day
    this.hour = hour
    this.minute = minute
    this.second = second
    this.tz_before_gmt = tz_before_gmt
    this.tz_hour = tz_hour
    this.tz_minute = tz_minute
  }

  /** Parses an RFC3339 date, returning undefined when it is malformed */
  static parse_rfc3339(value: string): DateTime | undefined {
    // 2004 - 06 - 28 T 23 : 43 : 45 . 000 Z
    //   0     1    2    3    4    5    6    7
    let pos = 0
    let parts = [0, 0, 0, 0, 0, 0, 0, 0]
    let partsSizes = [4, 2, 2, 2, 2, 2, 2, 2]
    let skipDigits = false
    let isPlus = true

    for (let i = 0; i < value.length; i++) {
      let ch = value.charCodeAt(i)
      if (ch >= 0x30 && ch <= 0x39 && !skipDigits) {
        if (partsSizes[pos] > 0) {
          partsSizes[pos] -= 1
          parts[pos] += (ch - 0x30) * Math.pow(10, partsSizes[pos])
        } else {
          return undefined
        }
      } else if (ch === 0x2d /* - */) {
        if (pos <= 1) {
          pos += 1
        } else if (pos === 5) {
          pos += 1
          isPlus = false
          skipDigits = false
        } else {
          return undefined
        }
      } else if (ch === 0x54 /* T */) {
        if (pos === 2) pos += 1
        else return undefined
      } else if (ch === 0x3a /* : */) {
        if (pos === 3 || pos === 4 || pos === 6) pos += 1
        else return undefined
      } else if (ch === 0x2b /* + */) {
        if (pos === 5) {
          pos += 1
          skipDigits = false
        } else {
          return undefined
        }
      } else if (ch === 0x2e /* . */) {
        if (pos === 5) skipDigits = true
        else return undefined
      }
    }

    if (pos < 5) return undefined
    return new DateTime(
      parts[0], parts[1], parts[2], parts[3], parts[4], parts[5], !isPlus, parts[6], parts[7]
    )
  }

  /** Creates a DateTime from a Unix timestamp in seconds (UTC) */
  static from_timestamp(timestamp: number): DateTime {
    let z = Math.floor(timestamp / 86400) + 719468
    let seconds = timestamp - Math.floor(timestamp / 86400) * 86400
    let era = Math.floor((z >= 0 ? z : z - 146096) / 146097)
    let doe = z - era * 146097
    let yoe = Math.floor((doe - Math.floor(doe / 1460) + Math.floor(doe / 36524) - Math.floor(doe / 146096)) / 365)
    let y = yoe + era * 400
    let doy = doe - (365 * yoe + Math.floor(yoe / 4) - Math.floor(yoe / 100))
    let mp = Math.floor((5 * doy + 2) / 153)
    let d = doy - Math.floor((153 * mp + 2) / 5) + 1
    let m = mp < 10 ? mp + 3 : mp - 9

    return new DateTime(
      y + (m <= 2 ? 1 : 0), m, d,
      Math.floor(seconds / 3600), Math.floor(seconds / 60) % 60, seconds % 60
    )
  }

  /** Returns true when every field is within its valid range */
  is_valid(): boolean {
    return this.tz_hour >= 0 && this.tz_hour <= 23 &&
      this.year >= 1900 && this.year <= 3000 &&
      this.tz_minute >= 0 && this.tz_minute <= 59 &&
      this.month >= 1 && this.month <= 12 &&
      this.day >= 1 && this.day <= 31 &&
      this.hour >= 0 && this.hour <= 23 &&
      this.minute >= 0 && this.minute <= 59 &&
      this.second >= 0 && this.second <= 59
  }

  /** Seconds since the Unix epoch, ignoring the timezone offset */
  to_timestamp_local(): number {
    let month = this.month
    let yearBase = 4800
    let mAdj = month - 3
    let carry = mAdj < 0 ? 1 : 0
    let adjust = carry > 0 ? 12 : 0
    let yAdj = this.year + yearBase - carry
    let monthDays = Math.floor(((mAdj + adjust) * 62719 + 769) / 2048)
    let leapDays = Math.floor(yAdj / 4) - Math.floor(yAdj / 100) + Math.floor(yAdj / 400)
    return (yAdj * 365 + leapDays + monthDays + (this.day - 1) - 2472632) * 86400 +
      this.hour * 3600 + this.minute * 60 + this.second
  }

  /** Seconds since the Unix epoch (1970-01-01T00:00:00Z) */
  to_timestamp(): number {
    return this.to_timestamp_local() +
      (this.tz_hour * 3600 + this.tz_minute * 60) * (this.tz_before_gmt ? 1 : -1)
  }

  /** Day of the week, where 0 is Sunday */
  day_of_week(): number {
    let days = Math.floor(this.to_timestamp_local() / 86400) + 4
    return ((days % 7) + 7) % 7
  }

  /** Returns the date as a JavaScript Date */
  to_date(): Date {
    return new Date(this.to_timestamp() * 1000)
  }

  /** Returns the date in RFC822 form, e.g. `Tue, 1 Jul 2003 10:52:37 +0200` */
  to_rfc822(): string {
    let sign = this.tz_before_gmt && (this.tz_hour > 0 || this.tz_minute > 0) ? '-' : '+'
    let month = MONTH_NAME[this.month - 1] !== undefined ? MONTH_NAME[this.month - 1] : ''
    return `${DOW[this.day_of_week()]}, ${this.day} ${month} ${pad(this.year, 4)} ` +
      `${pad(this.hour, 2)}:${pad(this.minute, 2)}:${pad(this.second, 2)} ` +
      `${sign}${pad(this.tz_hour, 2)}${pad(this.tz_minute, 2)}`
  }

  /** Returns the date in RFC3339 form, e.g. `2003-07-01T10:52:37+02:00` */
  to_rfc3339(): string {
    let date = `${pad(this.year, 4)}-${pad(this.month, 2)}-${pad(this.day, 2)}` +
      `T${pad(this.hour, 2)}:${pad(this.minute, 2)}:${pad(this.second, 2)}`
    if (this.tz_hour === 0 && this.tz_minute === 0) return date + 'Z'
    let sign = this.tz_before_gmt ? '-' : '+'
    return `${date}${sign}${pad(this.tz_hour, 2)}:${pad(this.tz_minute, 2)}`
  }

  toString(): string {
    return this.to_rfc3339()
  }
}

/** MIME part transfer encoding */
export enum Encoding {
  None = 0,
  QuotedPrintable = 1,
  Base64 = 2,
}

/** A Content-Type / Content-Disposition attribute */
export interface Attribute {
  name: string
  value: string
}

/** An RFC 2045 Content-Type or RFC 2183 Content-Disposition header value */
export class ContentType {
  c_type: string
  c_subtype?: string
  attributes?: Attribute[]

  constructor(c_type: string, c_subtype?: string, attributes?: Attribute[]) {
    this.c_type = c_type
    if (c_subtype !== undefined) this.c_subtype = c_subtype
    if (attributes !== undefined) this.attributes = attributes
  }

  ctype(): string {
    return this.c_type
  }

  subtype(): string | undefined {
    return this.c_subtype
  }

  /** Returns an attribute by name */
  attribute(name: string): string | undefined {
    return this.attributes?.find(a => a.name === name)?.value
  }

  has_attribute(name: string): boolean {
    return this.attributes !== undefined && this.attributes.some(a => a.name === name)
  }

  /** True when a Content-Disposition value is "attachment" */
  is_attachment(): boolean {
    return this.c_type.toLowerCase() === 'attachment'
  }

  /** True when a Content-Disposition value is "inline" */
  is_inline(): boolean {
    return this.c_type.toLowerCase() === 'inline'
  }
}

/**
 * An RFC5322 / RFC2369 internet address.
 *
 * Both fields are optional: real messages contain `From: Whomever` with a
 * display name and no address at all.
 *
 * This type is shared with the strict RFC5322 layer, so `email.from` and
 * `message.from()` produce the same objects.
 */
export class Mailbox {
  name?: string
  address?: string

  constructor(name?: string, address?: string) {
    if (name !== undefined) this.name = name
    if (address !== undefined) this.address = address
  }
}

/** An RFC5322 address group, e.g. `Undisclosed recipients:;` */
export class Group {
  name?: string
  addresses: Mailbox[]

  constructor(name: string | undefined, addresses: Mailbox[]) {
    if (name !== undefined) this.name = name
    this.addresses = addresses
  }
}

/** The value of an address header: either a flat list or a list of groups */
export type Address =
  | { kind: 'list'; value: Mailbox[] }
  | { kind: 'group'; value: Group[] }

/** A hostname or IP address, as found in a Received header */
export type Host =
  | { kind: 'name'; value: string }
  | { kind: 'ip'; value: string }

export type Protocol =
  | 'SMTP' | 'ESMTP' | 'ESMTPA' | 'ESMTPS' | 'ESMTPSA'
  | 'LMTP' | 'LMTPA' | 'LMTPS' | 'LMTPSA'
  | 'MMS'
  | 'UTF8SMTP' | 'UTF8SMTPA' | 'UTF8SMTPS' | 'UTF8SMTPSA'
  | 'UTF8LMTP' | 'UTF8LMTPA' | 'UTF8LMTPS' | 'UTF8LMTPSA'
  | 'HTTP' | 'HTTPS' | 'IMAP' | 'POP3' | 'Local'

export type TlsVersion =
  | 'SSLv2' | 'SSLv3'
  | 'TLSv1_0' | 'TLSv1_1' | 'TLSv1_2' | 'TLSv1_3'
  | 'DTLSv1_0' | 'DTLSv1_2' | 'DTLSv1_3'

export type Greeting = 'Helo' | 'Ehlo' | 'Lhlo'

/** A parsed Received header (RFC5321 4.4) */
export class Received {
  from?: Host
  from_ip?: string
  from_iprev?: string
  by?: Host
  for_?: string
  with?: Protocol
  tls_version?: TlsVersion
  tls_cipher?: string
  id?: string
  ident?: string
  helo?: Host
  helo_cmd?: Greeting
  via?: string
  date?: DateTime

  /** Returns the sending host, preferring the HELO name over the reverse DNS name */
  from_host(): string | undefined {
    let host = this.helo !== undefined ? this.helo : this.from
    return host !== undefined ? host.value : undefined
  }
}

/** A parsed header value */
export type HeaderValue =
  | { kind: 'text'; value: string }
  | { kind: 'text_list'; value: string[] }
  | { kind: 'content_type'; value: ContentType }
  | { kind: 'address'; value: Address }
  | { kind: 'datetime'; value: DateTime }
  | { kind: 'received'; value: Received }
  | { kind: 'empty' }

/** A message header field */
export interface Header {
  /** Canonical snake_case id for known headers (e.g. 'content_type'), or the raw name */
  name: string
  value: HeaderValue
  /** Offset of the header name */
  offset_field: number
  /** Offset right after the ':' separator */
  offset_start: number
  /** Offset right after the value's final newline */
  offset_end: number
}

/**
 * A text, binary or nested e-mail MIME part body.
 *
 * - text: any text/* part
 * - html: a text/html part
 * - binary: any other part type that is not text
 * - inline_binary: inline binary data (images, audio, video)
 * - message: nested RFC 5322 message
 * - multipart: multipart container, values are child part ids
 */
export type PartType =
  | { kind: 'text'; value: string }
  | { kind: 'html'; value: string }
  | { kind: 'binary'; value: Uint8Array }
  | { kind: 'inline_binary'; value: Uint8Array }
  | { kind: 'message'; value: Email }
  | { kind: 'multipart'; value: EmailPartId[] }

let headerText = (value: HeaderValue | undefined): string | undefined => {
  return value !== undefined && value.kind === 'text' ? value.value : undefined
}

let headerContentType = (value: HeaderValue | undefined): ContentType | undefined => {
  return value !== undefined && value.kind === 'content_type' ? value.value : undefined
}

/** Returns the value of the last header with the given name (as mail-parser does) */
export let headerValue = (headers: Header[], name: string): HeaderValue | undefined => {
  let resolved = resolveHeaderName(name)
  for (let i = headers.length - 1; i >= 0; i--) {
    if (headerNameMatches(headers[i].name, resolved)) return headers[i].value
  }
  return undefined
}

/** MIME message part */
export class EmailPart {
  headers: Header[]
  is_encoding_problem: boolean
  body: PartType
  encoding: Encoding
  offset_header: number
  offset_body: number
  offset_end: number

  constructor(
    headers: Header[],
    is_encoding_problem: boolean,
    body: PartType,
    encoding: Encoding,
    offset_header: number,
    offset_body: number,
    offset_end: number
  ) {
    this.headers = headers
    this.is_encoding_problem = is_encoding_problem
    this.body = body
    this.encoding = encoding
    this.offset_header = offset_header
    this.offset_body = offset_body
    this.offset_end = offset_end
  }

  /** Returns the value of the last header with the given name */
  header_value(name: string): HeaderValue | undefined {
    return headerValue(this.headers, name)
  }

  /** Returns the Content-Description field */
  content_description(): string | undefined {
    return headerText(this.header_value('content_description'))
  }

  /** Returns the Content-Disposition field */
  content_disposition(): ContentType | undefined {
    return headerContentType(this.header_value('content_disposition'))
  }

  /** Returns the Content-ID field */
  content_id(): string | undefined {
    return headerText(this.header_value('content_id'))
  }

  /** Returns the Content-Transfer-Encoding field */
  content_transfer_encoding(): string | undefined {
    return headerText(this.header_value('content_transfer_encoding'))
  }

  /** Returns the Content-Type field */
  content_type(): ContentType | undefined {
    return headerContentType(this.header_value('content_type'))
  }

  /** Returns the Content-Language field */
  content_language(): HeaderValue {
    return this.header_value('content_language') || { kind: 'empty' }
  }

  /** Returns the Content-Location field */
  content_location(): string | undefined {
    return headerText(this.header_value('content_location'))
  }

  /** Returns the attachment name, if any */
  attachment_name(): string | undefined {
    let name = this.content_disposition()?.attribute('filename')
    if (name !== undefined) return name
    return this.content_type()?.attribute('name')
  }

  /** True when the Content-Type matches the given type and subtype */
  is_content_type(type_: string, subtype: string): boolean {
    let ct = this.content_type()
    return (
      ct !== undefined &&
      ct.c_type.toLowerCase() === type_.toLowerCase() &&
      ct.c_subtype !== undefined &&
      ct.c_subtype.toLowerCase() === subtype.toLowerCase()
    )
  }

  /** Returns the part body when it is text or HTML */
  text_contents(): string | undefined {
    return this.body.kind === 'text' || this.body.kind === 'html' ? this.body.value : undefined
  }

  /** Returns the nested message when this part contains one */
  message(): Email | undefined {
    return this.body.kind === 'message' ? this.body.value : undefined
  }

  /** Returns the child part ids of a multipart container */
  sub_parts(): EmailPartId[] | undefined {
    return this.body.kind === 'multipart' ? this.body.value : undefined
  }

  is_empty(): boolean {
    switch (this.body.kind) {
      case 'text':
      case 'html':
        return this.body.value.length === 0
      case 'binary':
      case 'inline_binary':
        return this.body.value.length === 0
      case 'message':
        return this.body.value.parts.length === 0
      case 'multipart':
        return this.body.value.length === 0
    }
  }

  is_text(): boolean {
    return this.body.kind === 'text' || this.body.kind === 'html'
  }

  is_text_html(): boolean {
    return this.body.kind === 'html'
  }

  is_binary(): boolean {
    return this.body.kind === 'binary' || this.body.kind === 'inline_binary'
  }

  is_multipart(): boolean {
    return this.body.kind === 'multipart'
  }

  is_message(): boolean {
    return this.body.kind === 'message'
  }
}

/** An RFC 5322/RFC 822 message with its parsed MIME structure */
export class Email {
  /** Part ids of the parts to display as the HTML body */
  html_body: EmailPartId[] = []
  /** Part ids of the parts to display as the plain text body */
  text_body: EmailPartId[] = []
  /** Part ids of the attachments */
  attachments: EmailPartId[] = []
  /** All MIME parts of the message; part 0 is the root part */
  parts: EmailPart[] = []
  /** The raw message bytes the part offsets refer to */
  raw_message: Uint8Array = new Uint8Array(0)

  /**
   * Trace and resent field blocks -- trace fields grouped with the optional
   * fields that follow them, so you can tell which headers belong to the same
   * hop. Populated only by `Email.parseStrict`, since the grouping comes from
   * the RFC5322 grammar; `parse` leaves it undefined.
   *
   * Note that the grammar's `trace := return_path? received+` requires the
   * trace fields to be contiguous at the very start of the header block. Real
   * messages usually interleave them (Return-Path, Message-ID, Received...),
   * so in practice this is often empty -- it is empty for all 107 messages in
   * the test corpus. Use `received_all()` for the Received headers themselves.
   */
  prepended?: PrependedFieldBlock[]

  /**
   * Parses a message into its MIME structure.
   *
   * Accepts bytes, a string, or a readable byte stream. Given a stream this
   * returns a promise, because reading the stream is genuinely asynchronous;
   * given bytes or a string it returns the `Email` directly, since parsing
   * itself is synchronous.
   *
   * Tolerant and best-effort: any line endings, 8-bit content and malformed
   * structure are handled, and `undefined` comes back only when the input has
   * no headers at all.
   *
   * Options: `maxBytes` rejects oversized messages with `EmailTooLargeError`,
   * and `encoding` states how to turn string input into bytes (default
   * `'latin1'`, which is byte-preserving). Passing bytes is unambiguous and is
   * the recommended path.
   *
   * A stream is read to completion before parsing begins -- the parser needs
   * random access to the whole message. See docs/streaming.md.
   */
  static parse: {
    (input: Uint8Array | string, options?: ParseOptions): Email | undefined
    (input: ByteStream, options?: ParseOptions): Promise<Email | undefined>
    (
      input: Uint8Array | string | ByteStream, options?: ParseOptions
    ): Email | undefined | Promise<Email | undefined>
  }

  /** Like `parse`, but stops at the blank line ending the header block */
  static parseHeaders: {
    (input: Uint8Array | string, options?: ParseOptions): Email | undefined
    (input: ByteStream, options?: ParseOptions): Promise<Email | undefined>
    (
      input: Uint8Array | string | ByteStream, options?: ParseOptions
    ): Email | undefined | Promise<Email | undefined>
  }

  /**
   * Parses a message and validates it against the full RFC5322 grammar,
   * returning undefined when it does not conform.
   *
   * This runs the PEG grammar in addition to the MIME parser, so it is around
   * 130x slower than `parse` and requires CRLF line endings -- an LF-only
   * message is not valid RFC5322 and yields undefined. In exchange you get a
   * real validity check and `prepended`, the trace/resent field blocks.
   */
  static parseStrict: (input: string) => Email | undefined

  /** Returns false when at least one header field was successfully parsed */
  is_empty(): boolean {
    return this.parts.length === 0
  }

  /** Returns the root message part */
  root_part(): EmailPart {
    return this.parts[0]
  }

  /** Returns a parsed header value by name ('content_type', 'Subject', ...) */
  header(name: string): HeaderValue | undefined {
    return headerValue(this.parts[0].headers, name)
  }

  /** Returns the raw text of a header */
  header_raw(name: string): string | undefined {
    let resolved = resolveHeaderName(name)
    let headers = this.parts[0].headers
    for (let i = headers.length - 1; i >= 0; i--) {
      if (headerNameMatches(headers[i].name, resolved)) {
        return bytesToString(this.raw_message.subarray(headers[i].offset_start, headers[i].offset_end))
      }
    }
    return undefined
  }

  /** Returns all headers of this message */
  headers(): Header[] {
    return this.parts[0].headers
  }

  /** Returns the values of all headers with the given name */
  header_values(name: string): HeaderValue[] {
    let resolved = resolveHeaderName(name)
    return this.parts[0].headers.filter(h => headerNameMatches(h.name, resolved)).map(h => h.value)
  }

  /** Returns all headers as (name, raw value) pairs */
  headers_raw(): [string, string][] {
    return this.parts[0].headers.map(h => [
      h.name,
      bytesToString(this.raw_message.subarray(h.offset_start, h.offset_end)),
    ])
  }

  /** Returns a message body part as HTML, converting from plain text if needed */
  body_html(pos: number): string | undefined {
    let id = this.html_body[pos]
    if (id === undefined) return undefined
    let part = this.parts[id]
    if (part === undefined) return undefined
    if (part.body.kind === 'html') return part.body.value
    if (part.body.kind === 'text') return textToHtml(part.body.value)
    return undefined
  }

  /** Returns a message body part as plain text, converting from HTML if needed */
  body_text(pos: number): string | undefined {
    let id = this.text_body[pos]
    if (id === undefined) return undefined
    let part = this.parts[id]
    if (part === undefined) return undefined
    if (part.body.kind === 'text') return part.body.value
    if (part.body.kind === 'html') return htmlToText(part.body.value)
    return undefined
  }

  /**
   * Returns the raw, undecoded bytes of the message body: everything after the
   * blank line that ends the headers. Returns undefined when the message has
   * no body.
   *
   * This is a view into `raw_message`, not a copy. Use `body_text` / `body_html`
   * for content that has been transfer-decoded and charset-decoded.
   */
  raw_body(): Uint8Array | undefined {
    let root = this.parts[0]
    if (root === undefined || root.offset_body >= this.raw_message.length) return undefined
    return this.raw_message.subarray(root.offset_body, root.offset_end)
  }

  /** Returns `raw_body` as a string, one character per byte (latin1) */
  raw_body_text(): string | undefined {
    let bytes = this.raw_body()
    return bytes !== undefined ? bytesToString(bytes) : undefined
  }

  /* Typed accessors for the RFC5322 header fields. These return the same
     value types the strict `Email` layer produces. */

  private addressHeader(name: string): Address | undefined {
    let v = this.header(name)
    return v !== undefined && v.kind === 'address' ? v.value : undefined
  }

  private textHeader(name: string): string | undefined {
    let v = this.header(name)
    return v !== undefined && v.kind === 'text' ? v.value : undefined
  }

  /** Returns the From header */
  from(): Address | undefined { return this.addressHeader('from') }
  /** Returns the To header */
  to(): Address | undefined { return this.addressHeader('to') }
  /** Returns the Cc header */
  cc(): Address | undefined { return this.addressHeader('cc') }
  /** Returns the Bcc header */
  bcc(): Address | undefined { return this.addressHeader('bcc') }
  /** Returns the Reply-To header */
  reply_to(): Address | undefined { return this.addressHeader('reply_to') }
  /** Returns the Sender header */
  sender(): Address | undefined { return this.addressHeader('sender') }

  /** Returns the Date header */
  date(): DateTime | undefined {
    let v = this.header('date')
    return v !== undefined && v.kind === 'datetime' ? v.value : undefined
  }

  /** Returns the last Received header */
  received(): Received | undefined {
    let v = this.header('received')
    return v !== undefined && v.kind === 'received' ? v.value : undefined
  }

  /** Returns every Received header, in the order they appear */
  received_all(): Received[] {
    return this.header_values('received')
      .filter((v): v is { kind: 'received', value: Received } => v.kind === 'received')
      .map(v => v.value)
  }

  /** Returns the Subject header */
  subject(): string | undefined { return this.textHeader('subject') }
  /** Returns the Email-ID header */
  message_id(): string | undefined { return this.textHeader('message_id') }
  /** Returns the In-Reply-To header */
  in_reply_to(): HeaderValue { return this.header('in_reply_to') || { kind: 'empty' } }
  /** Returns the References header */
  references(): HeaderValue { return this.header('references') || { kind: 'empty' } }

  /** Returns a message part by id */
  part(pos: EmailPartId): EmailPart | undefined {
    return this.parts[pos]
  }

  /** Returns an inline HTML body part by position */
  html_part(pos: number): EmailPart | undefined {
    let id = this.html_body[pos]
    return id !== undefined ? this.parts[id] : undefined
  }

  /** Returns an inline text body part by position */
  text_part(pos: number): EmailPart | undefined {
    let id = this.text_body[pos]
    return id !== undefined ? this.parts[id] : undefined
  }

  /** Returns an attachment by position */
  attachment(pos: number): EmailPart | undefined {
    let id = this.attachments[pos]
    return id !== undefined ? this.parts[id] : undefined
  }

  text_body_count(): number {
    return this.text_body.length
  }

  html_body_count(): number {
    return this.html_body.length
  }

  attachment_count(): number {
    return this.attachments.length
  }

  /** Returns the plain text body parts */
  text_parts(): EmailPart[] {
    return this.text_body.map(id => this.parts[id]).filter(p => p !== undefined)
  }

  /** Returns the HTML body parts */
  html_parts(): EmailPart[] {
    return this.html_body.map(id => this.parts[id]).filter(p => p !== undefined)
  }

  /** Returns the attachment parts */
  attachment_parts(): EmailPart[] {
    return this.attachments.map(id => this.parts[id]).filter(p => p !== undefined)
  }

  /** Returns a preview of the message body */
  body_preview(previewLen: number): string | undefined {
    if (this.text_body.length > 0) {
      let text = this.body_text(0)
      return text !== undefined ? previewText(text, previewLen) : undefined
    } else if (this.html_body.length > 0) {
      let html = this.body_html(0)
      return html !== undefined ? previewText(htmlToText(html), previewLen) : undefined
    }
    return undefined
  }
}

/**
 * Maps bytes to characters one-to-one (latin1).
 *
 * Built in chunks rather than one concatenation per byte, which is ~15x
 * faster on a large body -- this backs `raw_body_text`, so it runs over the
 * whole message. `TextDecoder` cannot substitute here: its 'iso-8859-1' label
 * decodes as windows-1252, which differs over 0x80-0x9F.
 */
let bytesToString = (bytes: Uint8Array): string => {
  const CHUNK = 8192
  // `apply` accepts any array-like; the cast is for TypeScript's benefit
  if (bytes.length <= CHUNK) {
    return String.fromCharCode.apply(null, bytes as unknown as number[])
  }
  let parts: string[] = []
  for (let i = 0; i < bytes.length; i += CHUNK) {
    parts.push(String.fromCharCode.apply(
      null, bytes.subarray(i, i + CHUNK) as unknown as number[]
    ))
  }
  return parts.join('')
}

/** Truncates text to a maximum UTF-8 length, appending "..." when shortened */
export let previewText = (text: string, maxLen: number): string => {
  let utf8Len = (s: string): number => {
    let len = 0
    for (let i = 0; i < s.length; i++) {
      let code = s.codePointAt(i) as number
      if (code > 0xffff) i++
      len += code < 0x80 ? 1 : code < 0x800 ? 2 : code < 0x10000 ? 3 : 4
    }
    return len
  }

  if (utf8Len(text) > maxLen) {
    let addDots = maxLen > 6
    if (addDots) maxLen -= 3
    let result = ''
    let resultLen = 0
    for (let i = 0; i < text.length; i++) {
      let code = text.codePointAt(i) as number
      let chLen = code < 0x80 ? 1 : code < 0x800 ? 2 : code < 0x10000 ? 3 : 4
      if (chLen + resultLen > maxLen) break
      if (code > 0xffff) {
        result += text.substring(i, i + 2)
        i++
      } else {
        result += text[i]
      }
      resultLen += chLen
    }
    if (addDots) result += '...'
    return result
  }
  return text
}

/* ------------------------------------------------------------------------ *
 * Trace and resent field blocks.
 *
 * These come from the strict RFC5322 layer, which groups trace fields with
 * the optional fields that follow them so you can tell which headers belong
 * to the same hop. The MIME layer keeps headers as a flat list and has no
 * equivalent, so `Email.prepended` is populated only by `Email.parseStrict`.
 * ------------------------------------------------------------------------ */

export type resent_field_kind = 'resent_date' | 'resent_from' | 'resent_sender' | 'resent_to' | 'resent_cc' | 'resent_bcc' | 'resent_msg_id' | 'resent_reply_to'
export interface ResentFieldKind { kind: resent_field_kind }
export interface ResentDate extends ResentFieldKind { resent_date: DateTime, kind: 'resent_date' }
export interface ResentFrom extends ResentFieldKind { resent_from: Mailbox[], kind: 'resent_from' }
export interface ResentSender extends ResentFieldKind { resent_sender: Mailbox, kind: 'resent_sender' }
export interface ResentTo extends ResentFieldKind { resent_to: (Mailbox | Group)[], kind: 'resent_to' }
export interface ResentCc extends ResentFieldKind { resent_cc: (Mailbox | Group)[], kind: 'resent_cc' }
export interface ResentBcc extends ResentFieldKind { resent_bcc: (Mailbox | Group)[] | undefined, kind: 'resent_bcc' }
export interface ResentMsgId extends ResentFieldKind { resent_msg_id: string, kind: 'resent_msg_id' }
export interface ResentReplyTo extends ResentFieldKind { resent_reply_to: (Mailbox | Group)[], kind: 'resent_reply_to' }
export type ResentField = ResentDate | ResentFrom | ResentSender | ResentTo | ResentCc | ResentBcc | ResentMsgId | ResentReplyTo

export interface TraceField {
  return_path: Mailbox | undefined
  received: ReceivedToken[]
}

export interface ObsoleteTraceField {
  return_path: Mailbox | undefined
  received: (string | Mailbox)[]
}

export interface ReceivedToken {
  date_time: DateTime
  received_token: (string | Mailbox)[]
}

export type OptionalField = { name: string, body: string }
export type PrependedFieldBlock = { trace: TraceField, optional_fields: OptionalField[], kind: 'TraceFieldBlock' }
  | { trace: ObsoleteTraceField, optional_fields: OptionalField[], kind: 'ObsoleteTraceFieldBlock' }
  | { resent: ResentField[], kind: 'ResentFieldBlock' }
