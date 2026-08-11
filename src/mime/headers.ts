/*
 * Tolerant MIME header parsing: header name scanning plus the Content-Type,
 * unstructured, raw, message-id and comma-separated list field parsers.
 *
 * Ported from stalwartlabs/mail-parser (src/parsers/header.rs, src/parsers/fields/*)
 * SPDX-FileCopyrightText: 2020 Stalwart Labs LLC <hello@stalw.art>
 * SPDX-License-Identifier: Apache-2.0 OR MIT
 */
import { parseAddress } from './address'
import { decodeUtf8Lossy, charsetDecoder } from './charsets'
import { parseDate } from './date'
import { decodeHex, decodeRfc2047 } from './decoders'
import { parseReceived } from './received'
import { MessageStream, isAsciiWhitespace } from './stream'
import { Attribute, ContentType, Header, HeaderValue, knownHeaders } from './types'

const CR = 0x0d
const LF = 0x0a

/**
 * Parses all header fields of the part the stream is positioned at, appending
 * them to `headers`. Returns true when the empty line ending the header block
 * was reached, false at end of input.
 */
export let parseHeaders = (stream: MessageStream, headers: Header[]): boolean => {
  for (;;) {
    for (;;) {
      let ch = stream.peek()
      if (ch === LF) {
        stream.next()
        return true
      } else if (ch === undefined) {
        return false
      } else if (!isAsciiWhitespace(ch)) {
        break
      } else {
        stream.next()
      }
    }

    let offsetField = stream.offset()
    let name = parseHeaderName(stream)

    if (name !== undefined) {
      let fromOffset = stream.offset()
      let value: HeaderValue
      switch (name) {
        case 'subject':
        case 'comments':
        case 'content_description':
        case 'content_location':
        case 'content_transfer_encoding':
          value = parseUnstructured(stream)
          break
        case 'message_id':
        case 'references':
        case 'in_reply_to':
        case 'return_path':
        case 'content_id':
        case 'resent_message_id':
          value = parseId(stream)
          break
        case 'keywords':
        case 'content_language':
          value = parseCommaSeparated(stream)
          break
        case 'content_type':
        case 'content_disposition':
          value = parseContentType(stream)
          break
        case 'from':
        case 'to':
        case 'cc':
        case 'bcc':
        case 'reply_to':
        case 'sender':
        case 'resent_to':
        case 'resent_from':
        case 'resent_bcc':
        case 'resent_cc':
        case 'resent_sender':
        case 'list_archive':
        case 'list_help':
        case 'list_id':
        case 'list_owner':
        case 'list_post':
        case 'list_subscribe':
        case 'list_unsubscribe':
          value = parseAddress(stream)
          break
        case 'date':
        case 'resent_date':
          value = parseDate(stream)
          break
        case 'received':
          value = parseReceived(stream)
          break
        default:
          value = parseRaw(stream)
          break
      }

      headers.push({
        name: name,
        value: value,
        offset_field: offsetField,
        offset_start: fromOffset,
        offset_end: stream.offset(),
      })
    } else if (stream.isEof()) {
      return false
    }
  }
}

/**
 * Scans a header name up to the ':' separator. Returns undefined for lines
 * without a name (the line is consumed).
 */
export let parseHeaderName = (stream: MessageStream): string | undefined => {
  let tokenStart = 0
  let tokenEnd = 0
  let tokenLen = 0
  let lower = ''

  let ch: number | undefined
  while ((ch = stream.next()) !== undefined) {
    if (ch === 0x3a /* : */) {
      if (tokenStart !== 0) break
    } else if (ch === LF) {
      return undefined
    } else if (!isAsciiWhitespace(ch)) {
      if (tokenStart === 0) {
        tokenStart = stream.offset()
        tokenEnd = tokenStart
      } else {
        tokenEnd = stream.offset()
      }
      if (tokenLen < 30) {
        lower += String.fromCharCode(ch >= 0x41 && ch <= 0x5a ? ch + 32 : ch)
        tokenLen++
      }
    }
  }

  if (tokenStart !== 0) {
    return Object.prototype.hasOwnProperty.call(knownHeaders, lower)
      ? knownHeaders[lower]
      : decodeUtf8Lossy(stream.bytes(tokenStart - 1, tokenEnd))
  }
  return undefined
}

/** Unstructured text value with RFC 2047 encoded-word decoding */
export let parseUnstructured = (stream: MessageStream): HeaderValue => {
  let tokenStart = 0
  let tokenEnd = 0
  let tokens: string[] = []
  let lastIsEncoded = true

  let addToken = () => {
    if (tokenStart > 0) {
      if (tokens.length > 0) tokens.push(' ')
      tokens.push(decodeUtf8Lossy(stream.bytes(tokenStart - 1, tokenEnd)))
      tokenStart = 0
      lastIsEncoded = false
    }
  }

  let ch: number | undefined
  while ((ch = stream.next()) !== undefined) {
    if (ch === LF) {
      addToken()
      if (!stream.tryNextIsSpace()) {
        if (tokens.length === 0) return { kind: 'empty' }
        return { kind: 'text', value: tokens.join('') }
      } else {
        continue
      }
    } else if (ch === 0x20 || ch === 0x09 || ch === CR) {
      continue
    } else if (ch === 0x3d /* = */ && stream.peekChar(0x3f /* ? */)) {
      stream.checkpoint()
      let token = decodeRfc2047(stream)
      if (token !== undefined) {
        addToken()
        if (!lastIsEncoded) tokens.push(' ')
        tokens.push(token)
        lastIsEncoded = true
        continue
      }
      stream.restore()
    }

    if (tokenStart === 0) tokenStart = stream.offset()
    tokenEnd = stream.offset()
  }

  return { kind: 'empty' }
}

/** Raw text value: folded lines are preserved, only edges are trimmed */
export let parseRaw = (stream: MessageStream): HeaderValue => {
  let tokenStart = 0
  let tokenEnd = 0

  let ch: number | undefined
  while ((ch = stream.next()) !== undefined) {
    if (ch === LF) {
      if (!stream.tryNextIsSpace()) break
      else continue
    } else if (ch === 0x20 || ch === 0x09 || ch === CR) {
      continue
    }

    if (tokenStart === 0) tokenStart = stream.offset()
    tokenEnd = stream.offset()
  }

  if (tokenStart > 0) {
    return { kind: 'text', value: decodeUtf8Lossy(stream.bytes(tokenStart - 1, tokenEnd)) }
  }
  return { kind: 'empty' }
}

/** Consumes a header value without parsing it */
export let parseAndIgnore = (stream: MessageStream): void => {
  let ch: number | undefined
  while ((ch = stream.next()) !== undefined) {
    if (ch === LF && !stream.tryNextIsSpace()) break
  }
}

/** Message-id style value: a list of <...> ids */
export let parseId = (stream: MessageStream): HeaderValue => {
  let tokenStart = 0
  let tokenEnd = 0
  let tokenInvalidStart = 0
  let tokenInvalidEnd = 0
  let isIdPart = false
  let ids: string[] = []

  let ch: number | undefined
  while ((ch = stream.next()) !== undefined) {
    if (ch === LF) {
      if (!stream.tryNextIsSpace()) {
        if (ids.length === 1) return { kind: 'text', value: ids[0] }
        if (ids.length === 0) {
          if (tokenInvalidStart > 0) {
            return { kind: 'text', value: decodeUtf8Lossy(stream.bytes(tokenInvalidStart - 1, tokenInvalidEnd)) }
          }
          return { kind: 'empty' }
        }
        return { kind: 'text_list', value: ids }
      } else {
        continue
      }
    } else if (ch === 0x3c /* < */) {
      isIdPart = true
      continue
    } else if (ch === 0x3e /* > */) {
      isIdPart = false
      if (tokenStart > 0) {
        ids.push(decodeUtf8Lossy(stream.bytes(tokenStart - 1, tokenEnd)))
        tokenStart = 0
      } else {
        continue
      }
    } else if (ch === 0x20 || ch === 0x09 || ch === CR) {
      continue
    }

    if (isIdPart) {
      if (tokenStart === 0) tokenStart = stream.offset()
      tokenEnd = stream.offset()
    } else {
      if (tokenInvalidStart === 0) tokenInvalidStart = stream.offset()
      tokenInvalidEnd = stream.offset()
    }
  }

  return { kind: 'empty' }
}

/** Comma-separated list value with RFC 2047 encoded-word decoding */
export let parseCommaSeparated = (stream: MessageStream): HeaderValue => {
  let tokenStart = 0
  let tokenEnd = 0
  let isTokenStart = true
  let tokens: string[] = []
  let list: string[] = []

  let addToken = (addSpace: boolean) => {
    if (tokenStart > 0) {
      if (tokens.length > 0) tokens.push(' ')
      tokens.push(decodeUtf8Lossy(stream.bytes(tokenStart - 1, tokenEnd)))
      if (addSpace) tokens.push(' ')
      tokenStart = 0
      isTokenStart = true
    }
  }

  let addTokensToList = () => {
    if (tokens.length > 0) {
      list.push(tokens.join(''))
      tokens = []
    }
  }

  let ch: number | undefined
  while ((ch = stream.next()) !== undefined) {
    if (ch === LF) {
      addToken(false)
      if (!stream.tryNextIsSpace()) {
        addTokensToList()
        if (list.length === 1) return { kind: 'text', value: list[0] }
        if (list.length === 0) return { kind: 'empty' }
        return { kind: 'text_list', value: list }
      } else {
        continue
      }
    } else if (ch === 0x20 || ch === 0x09) {
      if (!isTokenStart) isTokenStart = true
      continue
    } else if (ch === 0x3d /* = */ && isTokenStart && stream.peekChar(0x3f /* ? */)) {
      stream.checkpoint()
      let token = decodeRfc2047(stream)
      if (token !== undefined) {
        addToken(true)
        tokens.push(token)
        continue
      }
      stream.restore()
    } else if (ch === 0x2c /* , */) {
      addToken(false)
      addTokensToList()
      continue
    } else if (ch === CR) {
      continue
    }

    if (isTokenStart) isTokenStart = false
    if (tokenStart === 0) tokenStart = stream.offset()
    tokenEnd = stream.offset()
  }

  return { kind: 'empty' }
}

const enum ContentState {
  Type,
  SubType,
  AttributeName,
  AttributeValue,
  AttributeQuotedValue,
  Comment,
}

/** Content-Type / Content-Disposition value with RFC 2231 and RFC 2047 support */
export let parseContentType = (stream: MessageStream): HeaderValue => {
  let state = ContentState.Type
  let stateStack: ContentState[] = []

  let cType: string | undefined = undefined
  let cSubtype: string | undefined = undefined

  let attrName: string | undefined = undefined
  let attrCharset: string | undefined = undefined
  let attrPosition = 0

  let values: string[] = []
  let attributes: Attribute[] = []
  let continuations: [string, number, string][] | undefined = undefined

  let tokenStart = 0
  let tokenEnd = 0

  let isContinuation = false
  let isEncodedAttribute = false
  let isEscaped = false
  let removeCrlf = false
  let isLowerCase = true
  let isTokenStart = true

  let resetParser = () => {
    tokenStart = 0
    isTokenStart = true
  }

  let addAttribute = (): boolean => {
    if (tokenStart > 0) {
      let attr = decodeUtf8Lossy(stream.bytes(tokenStart - 1, tokenEnd))
      if (!isLowerCase) {
        attr = attr.replace(/[A-Z]/g, c => c.toLowerCase())
        isLowerCase = true
      }
      if (state === ContentState.AttributeName) attrName = attr
      else if (state === ContentState.Type) cType = attr
      else cSubtype = attr
      resetParser()
      return true
    }
    return false
  }

  let addAttributeParameter = () => {
    if (tokenStart > 0) {
      let attrPart = decodeUtf8Lossy(stream.bytes(tokenStart - 1, tokenEnd))
      if (attrCharset === undefined) {
        attrCharset = attrPart
      } else {
        let languageName = (attrName !== undefined ? attrName : 'unknown') + '-language'
        if (!attributes.some(a => a.name === languageName)) {
          attributes.push({ name: languageName, value: attrPart })
        } else {
          values.push("'")
          values.push(attrPart)
        }
      }
      resetParser()
    }
  }

  let addPartialValue = (toCurPos: boolean) => {
    if (tokenStart > 0) {
      let inQuote = state === ContentState.AttributeQuotedValue
      values.push(decodeUtf8Lossy(
        stream.bytes(tokenStart - 1, inQuote && toCurPos ? stream.offset() - 1 : tokenEnd)
      ))
      if (!inQuote) values.push(' ')
      resetParser()
    }
  }

  let addValue = () => {
    if (attrName === undefined) return

    let hasValues = values.length > 0
    let value: string | undefined
    if (tokenStart > 0) {
      let raw = stream.bytes(tokenStart - 1, tokenEnd)
      if (!removeCrlf) {
        value = decodeUtf8Lossy(raw)
      } else {
        removeCrlf = false
        let filtered: number[] = []
        for (let i = 0; i < raw.length; i++) {
          if (raw[i] !== CR && raw[i] !== LF) filtered.push(raw[i])
        }
        value = decodeUtf8Lossy(Uint8Array.from(filtered))
      }
    } else {
      if (!hasValues) return
      value = undefined
    }

    if (!isContinuation) {
      let name = attrName
      attrName = undefined
      let attrValue: string
      if (!hasValues) {
        attrValue = value as string
      } else {
        if (value !== undefined) values.push(value)
        attrValue = values.join('')
      }
      attributes.push({ name: name, value: attrValue })
    } else {
      let name = attrName
      attrName = undefined
      let attrValue: string
      if (value !== undefined) {
        attrValue = hasValues ? values.join('') + value : value
      } else {
        attrValue = values.join('')
      }

      if (isEncodedAttribute) {
        let encoder = new TextEncoderLite()
        let [success, decodedBytes] = decodeHex(encoder.encode(attrValue))
        if (success) {
          let decoder = attrCharset !== undefined ? charsetDecoder(attrCharset) : undefined
          attrValue = decoder !== undefined ? decoder(decodedBytes) : decodeUtf8Lossy(decodedBytes)
        }
        isEncodedAttribute = false
      }

      if (attrPosition > 0) {
        let continuation: [string, number, string] = [name, attrPosition, attrValue]
        if (continuations !== undefined) continuations.push(continuation)
        else continuations = [continuation]
        attrPosition = 0
      } else {
        attributes.push({ name: name, value: attrValue })
      }
      isContinuation = false
      attrCharset = undefined
    }

    if (hasValues) values = []
    resetParser()
  }

  let addAttrPosition = (): boolean => {
    if (tokenStart > 0) {
      // Mirrors u32::from_str: optional '+', digits only, must fit in 32 bits
      let text = decodeUtf8Lossy(stream.bytes(tokenStart - 1, tokenEnd))
      let parsed = /^\+?[0-9]+$/.test(text) ? parseInt(text, 10) : 0
      attrPosition = parsed <= 0xffffffff ? parsed : 0
      resetParser()
      return true
    }
    return false
  }

  let mergeContinuations = () => {
    let conts = continuations as [string, number, string][]
    conts.sort((a, b) => {
      if (a[0] !== b[0]) return a[0] < b[0] ? -1 : 1
      if (a[1] !== b[1]) return a[1] - b[1]
      if (a[2] !== b[2]) return a[2] < b[2] ? -1 : 1
      return 0
    })
    for (let i = 0; i < conts.length; i++) {
      let [key, , value] = conts[i]
      let old = attributes.find(a => a.name === key)
      if (old !== undefined) old.value = old.value + value
      else attributes.push({ name: key, value: value })
    }
    conts.length = 0
  }

  let ch: number | undefined
  while ((ch = stream.next()) !== undefined) {
    tokenLoop: {
      if (ch === 0x20 || ch === 0x09) {
        if (!isTokenStart) isTokenStart = true
        if (state === ContentState.AttributeQuotedValue) {
          if (tokenStart === 0) {
            tokenStart = stream.offset()
            tokenEnd = tokenStart
          } else {
            tokenEnd = stream.offset()
          }
        }
        continue
      } else if (ch >= 0x41 && ch <= 0x5a /* A-Z */ && isLowerCase) {
        if (
          state === ContentState.Type ||
          state === ContentState.SubType ||
          state === ContentState.AttributeName
        ) {
          isLowerCase = false
        }
      } else if (ch === LF) {
        let nextIsSpace = stream.peekNextIsSpace()
        if (
          state === ContentState.Type ||
          state === ContentState.AttributeName ||
          state === ContentState.SubType
        ) {
          addAttribute()
        } else if (state === ContentState.AttributeValue) {
          addValue()
        } else if (state === ContentState.AttributeQuotedValue) {
          if (nextIsSpace) {
            stream.next()
            removeCrlf = true
            continue
          } else {
            addValue()
          }
        }

        if (nextIsSpace) {
          if (state === ContentState.Type) continue
          state = ContentState.AttributeName
          stream.next()
          if (!isTokenStart) isTokenStart = true
          continue
        } else {
          if (continuations !== undefined) mergeContinuations()
          if (cType !== undefined) {
            let ct = new ContentType(cType, cSubtype, attributes.length > 0 ? attributes : undefined)
            return { kind: 'content_type', value: ct }
          }
          return { kind: 'empty' }
        }
      } else if (ch === 0x2f /* / */ && state === ContentState.Type) {
        addAttribute()
        state = ContentState.SubType
        continue
      } else if (ch === 0x3b /* ; */) {
        if (
          state === ContentState.Type ||
          state === ContentState.SubType ||
          state === ContentState.AttributeName
        ) {
          addAttribute()
          state = ContentState.AttributeName
          continue
        } else if (state === ContentState.AttributeValue) {
          if (!isEscaped) {
            addValue()
            state = ContentState.AttributeName
          } else {
            isEscaped = false
          }
          continue
        }
      } else if (ch === 0x2a /* * */ && state === ContentState.AttributeName) {
        if (!isContinuation) {
          isContinuation = addAttribute()
        } else if (!isEncodedAttribute) {
          addAttrPosition()
          isEncodedAttribute = true
        } else {
          // Malformed data, reset parser.
          resetParser()
        }
        continue
      } else if (ch === 0x3d /* = */) {
        if (state === ContentState.AttributeName) {
          if (!isContinuation) {
            if (!addAttribute()) continue
          } else if (!isEncodedAttribute) {
            // If isContinuation && !isEncodedAttribute, the last character
            // was a '*' which means encoding
            isEncodedAttribute = !addAttrPosition()
          } else {
            resetParser()
          }
          state = ContentState.AttributeValue
          continue
        } else if (
          (state === ContentState.AttributeValue || state === ContentState.AttributeQuotedValue) &&
          isTokenStart &&
          stream.peekChar(0x3f /* ? */)
        ) {
          stream.checkpoint()
          let token = decodeRfc2047(stream)
          if (token !== undefined) {
            addPartialValue(false)
            values.push(token)
            continue
          }
          stream.restore()
        }
      } else if (ch === 0x22 /* " */) {
        if (state === ContentState.AttributeValue) {
          if (!isTokenStart) isTokenStart = true
          state = ContentState.AttributeQuotedValue
          continue
        } else if (state === ContentState.AttributeQuotedValue) {
          if (!isEscaped) {
            addValue()
            state = ContentState.AttributeName
            continue
          } else {
            isEscaped = false
          }
        } else {
          continue
        }
      } else if (ch === 0x5c /* \ */) {
        if (state === ContentState.AttributeQuotedValue || state === ContentState.AttributeValue) {
          if (!isEscaped) {
            addPartialValue(true)
            isEscaped = true
            continue
          } else {
            isEscaped = false
          }
        } else if (state === ContentState.Comment) {
          isEscaped = !isEscaped
          break tokenLoop
        } else {
          continue
        }
      } else if (
        ch === 0x27 /* ' */ &&
        isEncodedAttribute &&
        !isEscaped &&
        (state === ContentState.AttributeValue || state === ContentState.AttributeQuotedValue)
      ) {
        addAttributeParameter()
        continue
      } else if (ch === 0x28 /* ( */ && state !== ContentState.AttributeQuotedValue) {
        if (!isEscaped) {
          if (
            state === ContentState.Type ||
            state === ContentState.AttributeName ||
            state === ContentState.SubType
          ) {
            addAttribute()
          } else if (state === ContentState.AttributeValue) {
            addValue()
          }
          stateStack.push(state)
          state = ContentState.Comment
        } else {
          isEscaped = false
        }
        continue
      } else if (ch === 0x29 /* ) */ && state === ContentState.Comment) {
        if (!isEscaped) {
          state = stateStack.pop() as ContentState
          resetParser()
        } else {
          isEscaped = false
        }
        continue
      } else if (ch === CR) {
        continue
      }
    }

    if (isEscaped) isEscaped = false
    if (isTokenStart) isTokenStart = false

    if (tokenStart === 0) {
      tokenStart = stream.offset()
      tokenEnd = tokenStart
    } else {
      tokenEnd = stream.offset()
    }
  }

  return { kind: 'empty' }
}

/** Minimal ASCII-safe UTF-8 encoder used for RFC 2231 value re-encoding */
class TextEncoderLite {
  encode(text: string): Uint8Array {
    let bytes: number[] = []
    for (let i = 0; i < text.length; i++) {
      let code = text.codePointAt(i) as number
      if (code > 0xffff) i++
      if (code < 0x80) {
        bytes.push(code)
      } else if (code < 0x800) {
        bytes.push(0xc0 | (code >> 6), 0x80 | (code & 0x3f))
      } else if (code < 0x10000) {
        bytes.push(0xe0 | (code >> 12), 0x80 | ((code >> 6) & 0x3f), 0x80 | (code & 0x3f))
      } else {
        bytes.push(
          0xf0 | (code >> 18),
          0x80 | ((code >> 12) & 0x3f),
          0x80 | ((code >> 6) & 0x3f),
          0x80 | (code & 0x3f)
        )
      }
    }
    return Uint8Array.from(bytes)
  }
}
