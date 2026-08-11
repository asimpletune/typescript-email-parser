/*
 * The MIME message parser: parses a raw RFC 5322/RFC 822 message into a
 * Email with its full MIME part tree, decoding transfer encodings and
 * charsets along the way. Parsing is best-effort and never throws; malformed
 * messages are recovered as faithfully as possible.
 *
 * Ported from stalwartlabs/mail-parser (src/parsers/message.rs, src/parsers/mime.rs)
 * SPDX-FileCopyrightText: 2020 Stalwart Labs LLC <hello@stalw.art>
 * SPDX-License-Identifier: Apache-2.0 OR MIT
 */
import { charsetDecoder, decodeUtf8Lossy } from './charsets'
import {
  INVALID_OFFSET,
  decodeBase64Mime,
  decodeQuotedPrintableMime,
  mimePart,
} from './decoders'
import { parseHeaders } from './headers'
import { MessageStream } from './stream'
import {
  ContentType,
  Encoding,
  Header,
  Email,
  EmailPart,
  EmailPartId,
  PartType,
  headerValue,
} from './types'

const MAX_NESTED_ENCODED = 3

const CR = 0x0d
const LF = 0x0a

const enum MimeType {
  MultipartMixed,
  MultipartAlternative,
  MultipartRelated,
  MultipartDigest,
  TextPlain,
  TextHtml,
  TextOther,
  Inline,
  Email,
  Other,
}

let mimeType = (
  contentType: ContentType | undefined,
  parentContentType: MimeType
): [boolean, boolean, boolean, MimeType] => {
  if (contentType !== undefined) {
    let ctype = contentType.ctype()
    let subtype = contentType.subtype()
    if (ctype === 'multipart') {
      let mp =
        subtype === 'mixed' ? MimeType.MultipartMixed :
        subtype === 'alternative' ? MimeType.MultipartAlternative :
        subtype === 'related' ? MimeType.MultipartRelated :
        subtype === 'digest' ? MimeType.MultipartDigest :
        MimeType.Other
      return [true, false, false, mp]
    } else if (ctype === 'text') {
      if (subtype === 'plain') return [false, true, true, MimeType.TextPlain]
      if (subtype === 'html') return [false, true, true, MimeType.TextHtml]
      return [false, false, true, MimeType.TextOther]
    } else if (ctype === 'image' || ctype === 'audio' || ctype === 'video') {
      return [false, true, false, MimeType.Inline]
    } else if (ctype === 'message' && (subtype === 'rfc822' || subtype === 'global')) {
      return [false, false, false, MimeType.Email]
    }
    return [false, false, false, MimeType.Other]
  } else if (parentContentType === MimeType.MultipartDigest) {
    return [false, false, false, MimeType.Email]
  } else {
    return [false, true, true, MimeType.TextPlain]
  }
}

class ParserState {
  mimeType: MimeType = MimeType.Email
  mimeBoundary: Uint8Array | undefined = undefined
  inAlternative = false
  parts = 0
  htmlParts = 0
  textParts = 0
  needHtmlBody = true
  needTextBody = true
  partId: EmailPartId = 0
  subPartIds: EmailPartId[] = []
  offsetHeader = 0
  offsetBody = 0
  offsetEnd = 0
}

let asciiBytes = (text: string): Uint8Array => {
  let bytes = new Uint8Array(text.length)
  for (let i = 0; i < text.length; i++) bytes[i] = text.charCodeAt(i) & 0xff
  return bytes
}

/**
 * Converts parser input into raw bytes.
 *
 * A message is bytes; a JavaScript string is UTF-16 text, so the conversion
 * needs a stated encoding. This used to be inferred -- all characters <= 0xFF
 * meant latin1, otherwise UTF-8 -- which made the interpretation of the whole
 * string depend on a single character elsewhere in it. It is now explicit and
 * defaults to latin1, which is byte-preserving.
 */
let toBytes = (input: Uint8Array | string, encoding: 'latin1' | 'utf-8' = 'latin1'): Uint8Array => {
  if (typeof input !== 'string') return input
  if (encoding === 'utf-8') return new TextEncoder().encode(input)

  let bytes = new Uint8Array(input.length)
  for (let i = 0; i < input.length; i++) {
    let code = input.charCodeAt(i)
    if (code > 0xff) throw new EmailEncodingError(i, code)
    bytes[i] = code
  }
  return bytes
}

/* Boundary seeking (ported from src/parsers/mime.rs) */

let seekNextPart = (stream: MessageStream, boundary: Uint8Array): boolean => {
  if (boundary.length !== 0) {
    let lastCh = 0
    stream.checkpoint()
    let ch: number | undefined
    while ((ch = stream.next()) !== undefined) {
      if (ch === 0x2d /* - */ && lastCh === 0x2d && stream.trySkip(boundary)) {
        return true
      }
      lastCh = ch
    }
    stream.restore()
  }
  return false
}

let seekNextPartOffset = (stream: MessageStream, boundary: Uint8Array): number | undefined => {
  let lastCh = LF
  let offsetPos = stream.offset()
  stream.checkpoint()

  let ch: number | undefined
  while ((ch = stream.next()) !== undefined) {
    if (ch === LF) {
      offsetPos = lastCh === CR ? stream.offset() - 2 : stream.offset() - 1
    } else if (ch === 0x2d /* - */ && lastCh === 0x2d && stream.trySkip(boundary)) {
      return offsetPos
    }
    lastCh = ch
  }

  stream.restore()
  return undefined
}

let seekPartEnd = (stream: MessageStream, boundary: Uint8Array | undefined): [number, boolean] => {
  let lastCh = LF
  let beforeLastCh = 0
  let endPos = stream.offset()

  if (boundary !== undefined) {
    let ch: number | undefined
    while ((ch = stream.next()) !== undefined) {
      if (ch === LF) {
        endPos = lastCh === CR ? stream.offset() - 2 : stream.offset() - 1
      } else if (ch === 0x2d /* - */ && lastCh === 0x2d && stream.trySkip(boundary)) {
        if (beforeLastCh !== LF) {
          endPos = stream.offset() - boundary.length - 2
        }
        return [endPos, true]
      }
      beforeLastCh = lastCh
      lastCh = ch
    }
    return [stream.offset(), false]
  } else {
    stream.seekEnd()
    return [stream.offset(), true]
  }
}

let isMultipartEnd = (stream: MessageStream): boolean => {
  stream.checkpoint()
  let first = stream.next()
  let second = stream.peek()
  if (first === CR && second === LF) {
    stream.next()
    return false
  } else if (first === 0x2d /* - */ && second === 0x2d) {
    stream.next()
    return true
  } else if (first === LF) {
    return false
  } else if (first !== undefined && (first === 0x20 || first === 0x09 || first === 0x0c || first === CR)) {
    skipCrlf(stream)
    return false
  } else {
    stream.restore()
    return false
  }
}

let skipCrlf = (stream: MessageStream): void => {
  let ch: number | undefined
  while ((ch = stream.peek()) !== undefined) {
    if (ch === CR || ch === 0x20 || ch === 0x09) {
      stream.next()
    } else if (ch === LF) {
      stream.next()
      break
    } else {
      break
    }
  }
}

let decodeTextPart = (bytes: Uint8Array, contentType: ContentType | undefined): string => {
  let charset = contentType?.attribute('charset')
  if (charset !== undefined) {
    let decoder = charsetDecoder(charset)
    if (decoder !== undefined) return decoder(bytes)
  }
  return decodeUtf8Lossy(bytes)
}

/**
 * A byte stream, structurally compatible with the Web `ReadableStream` used by
 * Cloudflare Workers (`message.raw`), Node's `stream/web` and `fetch` bodies.
 */
export interface ByteStream {
  getReader(): {
    read(): Promise<{ done: boolean, value?: Uint8Array }>
    releaseLock(): void
    /** Present on Web streams; used to abort early when `maxBytes` is exceeded */
    cancel?(reason?: any): Promise<void>
  }
}

/**
 * Thrown when a message exceeds the `maxBytes` limit given to a parse call.
 *
 * Parsing is otherwise total -- this is the only error the parser raises, and
 * only when a limit is supplied.
 */
export class EmailTooLargeError extends Error {
  /** Size of the message in bytes, or of the stream prefix read so far */
  readonly size: number
  /** The limit that was exceeded */
  readonly maxBytes: number

  constructor(size: number, maxBytes: number) {
    super(`message is ${size} bytes, exceeding the ${maxBytes} byte limit`)
    this.name = 'EmailTooLargeError'
    this.size = size
    this.maxBytes = maxBytes
  }
}

/**
 * Thrown when string input contains a character that cannot be a single byte
 * and no encoding was given. Pass bytes, or say which encoding you meant.
 */
export class EmailEncodingError extends Error {
  /** Index of the offending character in the input string */
  readonly index: number
  /** Its UTF-16 code unit */
  readonly charCode: number

  constructor(index: number, charCode: number) {
    super(
      `character U+${charCode.toString(16).toUpperCase().padStart(4, '0')} at index ` +
      `${index} is not a single byte. Pass a Uint8Array, or set ` +
      `encoding: 'utf-8' if the string is text rather than raw bytes.`
    )
    this.name = 'EmailEncodingError'
    this.index = index
    this.charCode = charCode
  }
}

/** Options accepted by every parse entry point */
export interface ParseOptions {
  /**
   * Reject messages larger than this many bytes, throwing `EmailTooLargeError`.
   * Attachment sizes are attacker-controlled, so this is worth setting.
   */
  maxBytes?: number

  /**
   * How to turn string input into bytes. Ignored when passing a `Uint8Array`.
   *
   * - `'latin1'` (default): one character per byte, so a file read with
   *   `readFileSync(path, 'latin1')` round-trips exactly. A character above
   *   U+00FF throws `EmailEncodingError` rather than being silently truncated.
   * - `'utf-8'`: encode the string as UTF-8 first.
   *
   * Passing bytes avoids the question entirely and is the recommended path.
   */
  encoding?: 'latin1' | 'utf-8'
}

let checkSize = (size: number, maxBytes: number | undefined): void => {
  if (maxBytes !== undefined && size > maxBytes) throw new EmailTooLargeError(size, maxBytes)
}

/** True when the input looks like a Web-style readable byte stream */
let isByteStream = (input: unknown): input is ByteStream => {
  return input !== null && typeof input === 'object' &&
    typeof (input as ByteStream).getReader === 'function'
}

let parseBytes = (
  input: Uint8Array | string, options: ParseOptions, skipBody: boolean
): Email | undefined => {
  let bytes = toBytes(input, options.encoding)
  checkSize(bytes.length, options.maxBytes)
  return parseImpl(bytes, MAX_NESTED_ENCODED, skipBody)
}

/**
 * Parses a message into its MIME structure.
 *
 * Accepts bytes, a string, or a readable byte stream. Given a stream it
 * returns a promise, because reading the stream is genuinely asynchronous;
 * given bytes or a string it returns the `Email` directly, since parsing
 * itself is synchronous. A stream is read to completion before parsing
 * begins -- see docs/streaming.md.
 *
 * Tolerant and best-effort: any line endings, 8-bit content, and malformed
 * structure are all handled, and `undefined` comes back only when the input
 * contains no headers at all. The only errors raised are `EmailTooLargeError`
 * and `EmailEncodingError`, both of which you opt into.
 */
export function parseEmail(
  input: Uint8Array | string, options?: ParseOptions
): Email | undefined
export function parseEmail(
  input: ByteStream, options?: ParseOptions
): Promise<Email | undefined>
export function parseEmail(
  input: Uint8Array | string | ByteStream, options?: ParseOptions
): Email | undefined | Promise<Email | undefined>
export function parseEmail(
  input: Uint8Array | string | ByteStream, options: ParseOptions = {}
): Email | undefined | Promise<Email | undefined> {
  if (isByteStream(input)) {
    return collectStream(input, options.maxBytes).then(bytes => parseBytes(bytes, options, false))
  }
  return parseBytes(input, options, false)
}

/** Like `parseEmail`, but stops at the blank line ending the header block */
export function parseEmailHeaders(
  input: Uint8Array | string, options?: ParseOptions
): Email | undefined
export function parseEmailHeaders(
  input: ByteStream, options?: ParseOptions
): Promise<Email | undefined>
export function parseEmailHeaders(
  input: Uint8Array | string | ByteStream, options?: ParseOptions
): Email | undefined | Promise<Email | undefined>
export function parseEmailHeaders(
  input: Uint8Array | string | ByteStream, options: ParseOptions = {}
): Email | undefined | Promise<Email | undefined> {
  if (isByteStream(input)) {
    return collectStream(input, options.maxBytes).then(bytes => parseBytes(bytes, options, true))
  }
  return parseBytes(input, options, true)
}

/**
 * Reads a byte stream to completion and joins its chunks into one buffer.
 *
 * When `maxBytes` is set the limit is enforced *while* reading, and the stream
 * is cancelled as soon as it is exceeded -- an oversized message is never
 * fully buffered just to be rejected afterwards.
 */
let collectStream = async (input: ByteStream, maxBytes?: number): Promise<Uint8Array> => {
  let reader = input.getReader()
  let chunks: Uint8Array[] = []
  let total = 0
  let released = false

  try {
    for (;;) {
      let { done, value } = await reader.read()
      if (value !== undefined && value.length > 0) {
        chunks.push(value)
        total += value.length
        if (maxBytes !== undefined && total > maxBytes) {
          // Stop the producer rather than draining a message we are rejecting
          released = true
          if (reader.cancel !== undefined) {
            try { await reader.cancel() } catch (error) { /* already closed */ }
          } else {
            reader.releaseLock()
          }
          throw new EmailTooLargeError(total, maxBytes)
        }
      }
      if (done) break
    }
  } finally {
    if (!released) reader.releaseLock()
  }

  if (chunks.length === 1) return chunks[0]

  let result = new Uint8Array(total)
  let offset = 0
  for (let i = 0; i < chunks.length; i++) {
    result.set(chunks[i], offset)
    offset += chunks[i].length
  }
  return result
}

let parseImpl = (rawMessage: Uint8Array, depth: number, skipBody: boolean): Email | undefined => {
    let stream = new MessageStream(rawMessage)
    let message = new Email()
    let state = new ParserState()
    let stateStack: [ParserState, Email | undefined][] = []
    let partHeaders: Header[] = []

    outer: for (;;) {
      // Parse headers
      state.offsetHeader = stream.offset()
      if (!parseHeaders(stream, partHeaders)) break
      state.offsetBody = stream.offset()
      if (skipBody) break

      state.parts += 1
      state.subPartIds.push(message.parts.length)

      let ctValue = headerValue(partHeaders, 'content_type')
      let contentType = ctValue !== undefined && ctValue.kind === 'content_type' ? ctValue.value : undefined

      let [isMultipart, isInline, isText, mime] = mimeType(contentType, state.mimeType)

      if (isMultipart) {
        let mimeBoundary = contentType?.attribute('boundary')
        if (mimeBoundary !== undefined) {
          let boundaryBytes = asciiBytes(mimeBoundary)
          if (seekNextPart(stream, boundaryBytes)) {
            let partId = message.parts.length
            let newState = new ParserState()
            newState.inAlternative = state.inAlternative || mime === MimeType.MultipartAlternative
            newState.mimeType = mime
            newState.mimeBoundary = boundaryBytes
            newState.htmlParts = message.html_body.length
            newState.textParts = message.text_body.length
            newState.needHtmlBody = state.needHtmlBody
            newState.needTextBody = state.needTextBody
            newState.partId = partId
            message.parts.push(new EmailPart(
              partHeaders,
              false,
              { kind: 'multipart', value: [] },
              Encoding.None,
              state.offsetHeader,
              state.offsetBody,
              0
            ))
            partHeaders = []
            stateStack.push([state, undefined])
            state = newState
            skipCrlf(stream)
            continue
          } else {
            mime = MimeType.TextOther
            isText = true
          }
        }
      }

      let cteValue = headerValue(partHeaders, 'content_transfer_encoding')
      let cte = cteValue !== undefined && cteValue.kind === 'text'
        ? cteValue.value.replace(/[A-Z]/g, c => c.toLowerCase())
        : undefined
      let encoding =
        cte === 'base64' ? Encoding.Base64 :
        cte === 'quoted-printable' ? Encoding.QuotedPrintable :
        Encoding.None
      let decodeFnc =
        encoding === Encoding.Base64 ? decodeBase64Mime :
        encoding === Encoding.QuotedPrintable ? decodeQuotedPrintableMime :
        mimePart

      if (mime === MimeType.Email && encoding === Encoding.None) {
        let newState = new ParserState()
        newState.mimeType = MimeType.Email
        newState.mimeBoundary = state.mimeBoundary
        state.mimeBoundary = undefined
        newState.needHtmlBody = true
        newState.needTextBody = true
        newState.partId = message.parts.length

        message.attachments.push(message.parts.length)
        message.parts.push(new EmailPart(
          partHeaders,
          false,
          { kind: 'multipart', value: [] },
          encoding,
          state.offsetHeader,
          state.offsetBody,
          0
        ))
        partHeaders = []
        stateStack.push([state, message])
        message = new Email()
        state = newState
        continue
      }

      let [offsetEnd, bytes] = decodeFnc(
        stream,
        state.mimeBoundary !== undefined ? state.mimeBoundary : new Uint8Array(0)
      )

      // Attempt to recover contents of an invalid message
      let isEncodingProblem = offsetEnd === INVALID_OFFSET
      if (isEncodingProblem) {
        encoding = Encoding.None
        if (mime !== MimeType.TextPlain) mime = MimeType.TextOther
        isInline = false
        isText = true

        let [partEnd, boundaryFound] = seekPartEnd(stream, state.mimeBoundary)
        state.offsetEnd = partEnd
        bytes = stream.data.subarray(state.offsetBody, state.offsetEnd)

        if (!boundaryFound) state.mimeBoundary = undefined
      } else {
        state.offsetEnd = offsetEnd
      }

      let bodyPart: PartType
      if (mime !== MimeType.Email) {
        let contentDisposition = ((): ContentType | undefined => {
          let cd = headerValue(partHeaders, 'content_disposition')
          return cd !== undefined && cd.kind === 'content_type' ? cd.value : undefined
        })()

        let inline = isInline &&
          (contentDisposition === undefined || !contentDisposition.is_attachment()) &&
          (state.parts === 1 ||
            (state.mimeType !== MimeType.MultipartRelated &&
              (mime === MimeType.Inline ||
                contentType === undefined || !contentType.has_attribute('name'))))

        // If the message consists of a single text/plain part, classify it as
        // text regardless of encoding issues
        inline = inline ||
          (state.parts === 1 &&
            state.mimeType === MimeType.Email &&
            mime === MimeType.TextPlain &&
            isEncodingProblem)

        let addToHtml = false
        let addToText = false
        if (state.mimeType === MimeType.MultipartAlternative) {
          if (mime === MimeType.TextHtml) addToHtml = true
          else if (mime === MimeType.TextPlain) addToText = true
        } else if (inline) {
          if (state.inAlternative && (state.needTextBody || state.needHtmlBody)) {
            if (mime === MimeType.TextHtml) state.needTextBody = false
            else if (mime === MimeType.TextPlain) state.needHtmlBody = false
          }
          addToHtml = state.needHtmlBody
          addToText = state.needTextBody
        }

        if (addToHtml) message.html_body.push(message.parts.length)
        if (addToText) message.text_body.push(message.parts.length)

        if (isText) {
          let text = decodeTextPart(bytes, contentType)
          let isHtml = mime === MimeType.TextHtml

          if ((!addToHtml && isHtml) || (!addToText && !isHtml)) {
            message.attachments.push(message.parts.length)
          }

          bodyPart = isHtml ? { kind: 'html', value: text } : { kind: 'text', value: text }
        } else {
          message.attachments.push(message.parts.length)
          bodyPart = inline
            ? { kind: 'inline_binary', value: bytes }
            : { kind: 'binary', value: bytes }
        }
      } else {
        message.attachments.push(message.parts.length)

        if (depth !== 0) {
          let nestedMessage = parseImpl(bytes, depth - 1, false)
          if (nestedMessage !== undefined) {
            nestedMessage.raw_message = bytes
            bodyPart = { kind: 'message', value: nestedMessage }
          } else {
            isEncodingProblem = true
            bodyPart = { kind: 'binary', value: bytes }
          }
        } else {
          isEncodingProblem = true
          bodyPart = { kind: 'binary', value: bytes }
        }
      }

      // Add part
      message.parts.push(new EmailPart(
        partHeaders,
        isEncodingProblem,
        bodyPart,
        encoding,
        state.offsetHeader,
        state.offsetBody,
        state.offsetEnd
      ))
      partHeaders = []

      if (state.mimeBoundary !== undefined) {
        // Currently processing a MIME part
        inner: for (;;) {
          if (state.mimeType === MimeType.Email) {
            // Finished processing a nested message, restore parent message from stack
            let top = stateStack.pop()
            if (top !== undefined && top[1] !== undefined) {
              let [prevState, prevMessage] = top as [ParserState, Email]
              let offsetEnd: number
              if (state.mimeBoundary !== undefined) {
                let pos = Math.max(stream.offset() - (state.mimeBoundary.length + 2), 0)
                let chBefore = pos >= 2 ? stream.data[pos - 2] : undefined
                offsetEnd = chBefore === CR ? pos - 2 : pos - 1
              } else {
                offsetEnd = stream.offset()
              }
              message.raw_message = rawMessage

              let part = prevMessage.parts[state.partId]
              if (part !== undefined) {
                part.offset_end = offsetEnd
                if (message.is_empty()) {
                  part.is_encoding_problem = true
                  part.body = {
                    kind: 'text',
                    value: decodeUtf8Lossy(rawMessage.subarray(part.offset_body, offsetEnd)),
                  }
                } else {
                  part.body = { kind: 'message', value: message }
                }
              }

              message = prevMessage
              prevState.mimeBoundary = state.mimeBoundary
              state = prevState
            } else {
              // Cannot restore the parent message; the popped entry is
              // discarded and recovery continues below (as in mail-parser)
              break outer
            }
          }

          if (isMultipartEnd(stream)) {
            // End of MIME part reached
            if (
              state.mimeType === MimeType.MultipartAlternative &&
              state.needHtmlBody &&
              state.needTextBody
            ) {
              // Found HTML part only
              if (
                state.textParts === message.text_body.length &&
                state.htmlParts !== message.html_body.length
              ) {
                for (let i = state.htmlParts; i < message.html_body.length; i++) {
                  message.text_body.push(message.html_body[i])
                }
              }

              // Found text part only
              if (
                state.htmlParts === message.html_body.length &&
                state.textParts !== message.text_body.length
              ) {
                for (let i = state.textParts; i < message.text_body.length; i++) {
                  message.html_body.push(message.text_body[i])
                }
              }
            }

            let part = message.parts[state.partId]
            if (part !== undefined) {
              // Add substructure to the parent part
              if (state.subPartIds.length !== 1 || state.subPartIds[0] !== 0) {
                part.body = { kind: 'multipart', value: state.subPartIds }
                state.subPartIds = []
              }

              // Restore ancestor's state
              let top = stateStack.pop()
              if (top !== undefined) {
                state = top[0]
                if (state.mimeBoundary !== undefined) {
                  // Ancestor has a MIME boundary, seek it
                  let offset = seekNextPartOffset(stream, state.mimeBoundary)
                  if (offset !== undefined) {
                    part.offset_end = offset
                    continue inner
                  }
                }
              }

              // This part has no boundary, update end offset
              part.offset_end = stream.offset()
            }

            break outer
          } else {
            // Headers of the next part expected next, break inner loop
            break inner
          }
        }
      } else if (stream.offset() >= stream.len()) {
        break outer
      }
    }

    // Corrupted MIME message, try to recover whatever is possible
    for (;;) {
      let top = stateStack.pop()
      if (top === undefined) break
      let [prevState, prevMessage] = top

      if (prevMessage !== undefined) {
        message.raw_message = rawMessage

        let part = prevMessage.parts[state.partId]
        if (part !== undefined) {
          part.offset_end = stream.offset()
          if (message.is_empty()) {
            part.is_encoding_problem = true
            part.body = {
              kind: 'text',
              value: recoverText(rawMessage, part.offset_body, stream.offset(), state.mimeBoundary),
            }
          } else {
            part.body = { kind: 'message', value: message }
          }
        }
        message = prevMessage
      } else {
        let part = message.parts[state.partId]
        if (part !== undefined) {
          part.offset_end = stream.offset()
          if (state.subPartIds.length !== 1 || state.subPartIds[0] !== 0) {
            part.body = { kind: 'multipart', value: state.subPartIds }
          }
        }
      }
      state = prevState
    }

    message.raw_message = rawMessage

    if (!message.is_empty()) {
      message.parts[0].offset_end = rawMessage.length
      return message
    } else if (partHeaders.length > 0) {
      // Email without a body
      message.parts.push(new EmailPart(
        partHeaders,
        true,
        { kind: 'text', value: '' },
        Encoding.None,
        0,
        rawMessage.length,
        rawMessage.length
      ))
      return message
    } else {
    return undefined
  }
}

/**
 * Recovers the text of an interrupted nested message, stripping a trailing
 * "--boundary--" when present.
 */
let recoverText = (
  rawMessage: Uint8Array,
  offsetBody: number,
  offsetEnd: number,
  mimeBoundary: Uint8Array | undefined
): string => {
  let rawText = rawMessage.subarray(offsetBody, offsetEnd)
  let text = strictUtf8(rawText)
  if (text !== undefined && mimeBoundary !== undefined) {
    let boundary = ''
    for (let i = 0; i < mimeBoundary.length; i++) boundary += String.fromCharCode(mimeBoundary[i])
    let idx = text.lastIndexOf(boundary)
    if (idx !== -1) {
      let before = text.substring(0, idx)
      if (before.length >= 2 && before.substring(before.length - 2) === '--') {
        let stripped = before.substring(0, before.length - 2)
        if (stripped.length > 0 && stripped[stripped.length - 1] === '\n') {
          stripped = stripped.substring(0, stripped.length - 1)
        }
        if (stripped.length > 0 && stripped[stripped.length - 1] === '\r') {
          stripped = stripped.substring(0, stripped.length - 1)
        }
        return stripped
      }
    }
  }
  return decodeUtf8Lossy(rawText)
}

/** Strict UTF-8 decoding; undefined when the bytes are not valid UTF-8 */
let strictUtf8 = (bytes: Uint8Array): string | undefined => {
  let i = 0
  while (i < bytes.length) {
    let b = bytes[i]
    if (b < 0x80) {
      i++
    } else if (b >= 0xc2 && b <= 0xdf) {
      if (i + 1 >= bytes.length || (bytes[i + 1] & 0xc0) !== 0x80) return undefined
      i += 2
    } else if (b >= 0xe0 && b <= 0xef) {
      if (i + 2 >= bytes.length) return undefined
      let b1 = bytes[i + 1]
      let lo = b === 0xe0 ? 0xa0 : 0x80
      let hi = b === 0xed ? 0x9f : 0xbf
      if (b1 < lo || b1 > hi || (bytes[i + 2] & 0xc0) !== 0x80) return undefined
      i += 3
    } else if (b >= 0xf0 && b <= 0xf4) {
      if (i + 3 >= bytes.length) return undefined
      let b1 = bytes[i + 1]
      let lo = b === 0xf0 ? 0x90 : 0x80
      let hi = b === 0xf4 ? 0x8f : 0xbf
      if (b1 < lo || b1 > hi || (bytes[i + 2] & 0xc0) !== 0x80 || (bytes[i + 3] & 0xc0) !== 0x80) {
        return undefined
      }
      i += 4
    } else {
      return undefined
    }
  }
  return decodeUtf8Lossy(bytes)
}
