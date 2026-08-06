/*
 * MIME message types: Message, MessagePart, PartType and header values.
 *
 * The API mirrors stalwartlabs/mail-parser (src/lib.rs, src/core/*)
 * SPDX-FileCopyrightText: 2020 Stalwart Labs LLC <hello@stalw.art>
 * SPDX-License-Identifier: Apache-2.0 OR MIT
 */
import { htmlToText, textToHtml } from './html'

/** Unique ID representing a MIME part within a message (index into Message.parts) */
export type MessagePartId = number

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
 * A parsed header value.
 *
 * Note: address, date and Received headers are currently kept as raw 'text'
 * values by the MIME parser; the Email class provides typed RFC 5322 values
 * for them.
 */
export type HeaderValue =
  | { kind: 'text'; value: string }
  | { kind: 'text_list'; value: string[] }
  | { kind: 'content_type'; value: ContentType }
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
  | { kind: 'message'; value: Message }
  | { kind: 'multipart'; value: MessagePartId[] }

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
export class MessagePart {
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
  message(): Message | undefined {
    return this.body.kind === 'message' ? this.body.value : undefined
  }

  /** Returns the child part ids of a multipart container */
  sub_parts(): MessagePartId[] | undefined {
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
export class Message {
  /** Part ids of the parts to display as the HTML body */
  html_body: MessagePartId[] = []
  /** Part ids of the parts to display as the plain text body */
  text_body: MessagePartId[] = []
  /** Part ids of the attachments */
  attachments: MessagePartId[] = []
  /** All MIME parts of the message; part 0 is the root part */
  parts: MessagePart[] = []
  /** The raw message bytes the part offsets refer to */
  raw_message: Uint8Array = new Uint8Array(0)

  /** Returns false when at least one header field was successfully parsed */
  is_empty(): boolean {
    return this.parts.length === 0
  }

  /** Returns the root message part */
  root_part(): MessagePart {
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

  /** Returns a message part by id */
  part(pos: MessagePartId): MessagePart | undefined {
    return this.parts[pos]
  }

  /** Returns an inline HTML body part by position */
  html_part(pos: number): MessagePart | undefined {
    let id = this.html_body[pos]
    return id !== undefined ? this.parts[id] : undefined
  }

  /** Returns an inline text body part by position */
  text_part(pos: number): MessagePart | undefined {
    let id = this.text_body[pos]
    return id !== undefined ? this.parts[id] : undefined
  }

  /** Returns an attachment by position */
  attachment(pos: number): MessagePart | undefined {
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
  text_parts(): MessagePart[] {
    return this.text_body.map(id => this.parts[id]).filter(p => p !== undefined)
  }

  /** Returns the HTML body parts */
  html_parts(): MessagePart[] {
    return this.html_body.map(id => this.parts[id]).filter(p => p !== undefined)
  }

  /** Returns the attachment parts */
  attachment_parts(): MessagePart[] {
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

let bytesToString = (bytes: Uint8Array): string => {
  let result = ''
  for (let i = 0; i < bytes.length; i++) result += String.fromCharCode(bytes[i])
  return result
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
