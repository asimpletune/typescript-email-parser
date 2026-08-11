/*
 * RFC5322 / RFC822 date field parsing.
 *
 * Ported from stalwartlabs/mail-parser (src/parsers/fields/date.rs)
 * SPDX-FileCopyrightText: 2020 Stalwart Labs LLC <hello@stalw.art>
 * SPDX-License-Identifier: Apache-2.0 OR MIT
 */
import { MessageStream } from './stream'
import { DateTime, HeaderValue } from './types'

const LF = 0x0a

export const DOW = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat']
export const MONTH = [
  'Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec',
]

/**
 * Perfect-hash tables for month names: the 2nd and 3rd letters of a month name
 * sum to a unique index into MONTH_MAP.
 */
let MONTH_HASH = [
  31, 31, 31, 31, 31, 31, 31, 31, 31, 31, 31, 31, 31, 31, 31, 31, 31, 31, 31, 31, 31, 31, 31, 31,
  31, 31, 31, 31, 31, 31, 31, 31, 31, 31, 31, 31, 31, 31, 31, 31, 31, 31, 31, 31, 31, 31, 31, 31,
  31, 31, 31, 31, 31, 31, 31, 31, 31, 31, 31, 31, 31, 31, 31, 31, 31, 31, 31, 31, 31, 31, 31, 31,
  31, 31, 31, 31, 31, 31, 31, 31, 31, 31, 31, 31, 31, 31, 31, 31, 31, 31, 31, 31, 31, 31, 31, 31,
  31, 0, 14, 4, 31, 10, 31, 14, 31, 31, 31, 31, 4, 31, 10, 15, 15, 31, 5, 31, 0, 5, 15, 31,
  31, 0, 31, 31, 31, 31, 31, 31, 31, 31, 31, 31, 31, 31, 31, 31, 31, 31, 31, 31, 31, 31, 31, 31,
  31, 31, 31, 31, 31, 31, 31, 31, 31, 31, 31, 31, 31, 31, 31, 31, 31, 31, 31, 31, 31, 31, 31, 31,
  31, 31, 31, 31, 31, 31, 31, 31, 31, 31, 31, 31, 31, 31, 31, 31, 31, 31, 31, 31, 31, 31, 31, 31,
  31, 31, 31, 31, 31, 31, 31, 31, 31, 31, 31, 31, 31, 31, 31, 31, 31, 31, 31, 31, 31, 31, 31, 31,
  31, 31, 31, 31, 31, 31, 31, 31, 31, 31, 31, 31, 31, 31, 31, 31, 31, 31, 31, 31, 31, 31, 31, 31,
  31, 31, 31, 31, 31, 31, 31, 31, 31, 31, 31, 31, 31, 31, 31, 31,
]

let MONTH_MAP = [
  5, 0, 0, 0, 10, 3, 0, 0, 0, 7, 1, 0, 0, 0, 12, 6, 0, 0, 0, 8, 4, 0, 0, 0, 2, 9, 0, 0, 0, 0, 11,
]

/** Obsolete North American timezone abbreviations (RFC5322 4.3), in hours */
let OBS_ZONE: { [name: string]: number } = {
  'EDT': -4,
  'EST': -5,
  'CDT': -5,
  'CST': -6,
  'MDT': -6,
  'MST': -7,
  'PDT': -7,
  'PST': -8,
}

/**
 * Reads a three-letter obsolete timezone name. `first` is the letter already
 * consumed; two more bytes are taken from the stream regardless of whether the
 * name is recognised. Returns the offset in hours, 0 when unknown.
 */
let obsZone = (stream: MessageStream, first: number): number => {
  let name = String.fromCharCode(first)
  for (let i = 1; i < 3; i++) {
    let ch = stream.next()
    if (ch === undefined) break
    name += String.fromCharCode(ch)
  }
  return Object.prototype.hasOwnProperty.call(OBS_ZONE, name) ? OBS_ZONE[name] : 0
}

/**
 * Parses a Date header. Tolerant of the obsolete syntax, comments, folding and
 * the trailing date of a Received field (a ';' resets the parser).
 */
export let parseDate = (stream: MessageStream): HeaderValue => {
  let pos = 0
  //          day  month  year  hour  minute  second  tz
  let parts = [0, 0, 0, 0, 0, 0, 0]
  let partsSizes = [2, 2, 4, 2, 2, 2, 4]
  let monthHash = 0
  let monthPos = 0

  let isPlus = true
  let isNewToken = true
  let ignore = true
  let commentCount = 0

  let ch: number | undefined
  while ((ch = stream.next()) !== undefined) {
    let nextPart = false

    if (ch === LF) {
      if (stream.tryNextIsSpace()) {
        if (!isNewToken && !ignore && commentCount === 0) {
          nextPart = true
        } else {
          continue
        }
      } else {
        break
      }
    } else if (commentCount > 0) {
      if (ch === 0x29 /* ) */) commentCount -= 1
      else if (ch === 0x28 /* ( */) commentCount += 1
      else if (ch === 0x5c /* \ */) stream.trySkipChar(0x29)
      continue
    } else if (ch >= 0x30 && ch <= 0x39 /* 0-9 */) {
      if (pos < 7 && partsSizes[pos] > 0) {
        partsSizes[pos] -= 1
        parts[pos] += (ch - 0x30) * Math.pow(10, partsSizes[pos])
        ignore = false
      }
      isNewToken = false
    } else if (ch === 0x3a /* : */ && !isNewToken && !ignore && (pos === 3 || pos === 4)) {
      nextPart = true
    } else if (ch === 0x2b /* + */) {
      pos = 6
    } else if (ch === 0x2d /* - */) {
      isPlus = false
      pos = 6
    } else if ((ch === 0x20 || ch === 0x09) && !isNewToken && !ignore) {
      nextPart = true
    } else if ((ch >= 0x61 && ch <= 0x7a) || (ch >= 0x41 && ch <= 0x5a) /* a-z A-Z */) {
      if (pos === 1) {
        if (monthPos >= 1 && monthPos <= 2) {
          monthHash += MONTH_HASH[ch <= 0x5a ? ch + 32 : ch]
        }
        monthPos += 1
      }
      if (pos === 6) {
        let zone = obsZone(stream, ch)
        isPlus = zone >= 0
        parts[pos] = 100 * Math.abs(zone)
        partsSizes[pos] = 0
        nextPart = true
      }
      isNewToken = false
    } else if (ch === 0x28 /* ( */) {
      commentCount += 1
      isNewToken = true
      continue
    } else if (ch === 0x3b /* ; */) {
      // May be parsing a Received field, reset state.
      pos = 0
      parts = [0, 0, 0, 0, 0, 0, 0]
      partsSizes = [2, 2, 4, 2, 2, 2, 4]
      monthHash = 0
      monthPos = 0
      isPlus = true
      isNewToken = true
      ignore = true
      continue
    }
    // ',' and '\r' and anything else fall through

    if (nextPart) {
      if (pos < 7 && partsSizes[pos] > 0) {
        parts[pos] = Math.floor(parts[pos] / Math.pow(10, partsSizes[pos]))
      }
      pos += 1
      isNewToken = true
    }
  }

  if (pos >= 6) {
    let month = monthPos === 3 ? (MONTH_MAP[monthHash] || 0) : parts[1]
    if (month < 1 || month > 12) return { kind: 'empty' }

    let year = parts[2]
    if (year >= 0 && year <= 49) year += 2000
    else if (year >= 50 && year <= 99) year += 1900

    return {
      kind: 'datetime',
      value: new DateTime(
        year,
        month,
        parts[0],
        parts[3],
        parts[4],
        parts[5],
        !isPlus,
        Math.floor(parts[6] / 100) % 24,
        (parts[6] % 100) % 60
      ),
    }
  }

  return { kind: 'empty' }
}
