/*
 * Charset decoding: maps MIME charset labels to decoder functions.
 *
 * Ported from stalwartlabs/mail-parser (src/decoders/charsets/*)
 * SPDX-FileCopyrightText: 2020 Stalwart Labs LLC <hello@stalw.art>
 * SPDX-License-Identifier: Apache-2.0 OR MIT
 *
 * Single-byte charsets use tables ported directly from mail-parser so decoding
 * is byte-for-byte identical. Multi-byte charsets (Shift_JIS, Big5, GB18030,
 * EUC-JP/KR, ISO-2022-JP, ...) use Node's WHATWG TextDecoder, which is the same
 * specification mail-parser's encoding_rs backend implements.
 */
// TextDecoder/TextEncoder are globals in Node 11+ and in Workers; importing
// them from 'util' would tie the package to Node.
import * as tables from './charset.tables'
import { base64Val } from './decoders'

export type CharsetDecoder = (bytes: Uint8Array) => string

const REPLACEMENT_CHARACTER = '�'

/**
 * Number of characters built per `String.fromCharCode` call.
 *
 * Chunking beats appending one character at a time by roughly 10x on large
 * parts, and stays well under the argument-count limit for `apply`.
 */
const CHUNK = 8192

/** Builds a string from UTF-16 code units without a concatenation per unit */
let fromCodeUnits = (units: Uint16Array, length: number): string => {
  if (length <= CHUNK) {
    // `apply` accepts any array-like; the cast is for TypeScript's benefit
    return String.fromCharCode.apply(
      null, units.subarray(0, length) as unknown as number[]
    )
  }
  let parts: string[] = []
  for (let i = 0; i < length; i += CHUNK) {
    parts.push(String.fromCharCode.apply(
      null, units.subarray(i, Math.min(i + CHUNK, length)) as unknown as number[]
    ))
  }
  return parts.join('')
}

let singleByte = (table: string): CharsetDecoder => {
  // Precompute the code points once, so decoding is a table lookup into a
  // typed array rather than a string index per byte
  let codes = new Uint16Array(256)
  for (let i = 0; i < 256; i++) codes[i] = table.charCodeAt(i)

  return bytes => {
    let units = new Uint16Array(Math.min(CHUNK, bytes.length))
    let parts: string[] = []
    for (let i = 0; i < bytes.length; i += CHUNK) {
      let n = Math.min(CHUNK, bytes.length - i)
      for (let j = 0; j < n; j++) units[j] = codes[bytes[i + j]]
      parts.push(fromCodeUnits(units, n))
    }
    return parts.length === 1 ? parts[0] : parts.join('')
  }
}

let textDecoders: { [label: string]: TextDecoder } = {}
let whatwg = (label: string): CharsetDecoder => {
  return bytes => {
    let decoder = textDecoders[label] || (textDecoders[label] = new TextDecoder(label))
    return decoder.decode(bytes)
  }
}

/** Lossy UTF-8 decoding (invalid sequences become U+FFFD) */
export let decodeUtf8Lossy: CharsetDecoder = bytes => {
  let decoder = textDecoders['utf-8'] || (textDecoders['utf-8'] = new TextDecoder('utf-8'))
  return decoder.decode(bytes)
}

let decodeUtf16Units = (units: number[]): string => {
  // Mirrors Rust's char::decode_utf16: lone surrogates become U+FFFD
  let result = ''
  for (let i = 0; i < units.length; i++) {
    let u = units[i]
    if (u >= 0xd800 && u <= 0xdbff) {
      let next = units[i + 1]
      if (next !== undefined && next >= 0xdc00 && next <= 0xdfff) {
        result += String.fromCharCode(u, next)
        i++
      } else {
        result += REPLACEMENT_CHARACTER
      }
    } else if (u >= 0xdc00 && u <= 0xdfff) {
      result += REPLACEMENT_CHARACTER
    } else {
      result += String.fromCharCode(u)
    }
  }
  return result
}

let utf16With = (be: boolean): CharsetDecoder => {
  return bytes => {
    if (bytes.length < 2) return ''
    let units: number[] = []
    // Trailing odd byte is dropped, matching chunks_exact(2)
    for (let i = 0; i + 1 < bytes.length; i += 2) {
      units.push(be ? (bytes[i] << 8) | bytes[i + 1] : bytes[i] | (bytes[i + 1] << 8))
    }
    return decodeUtf16Units(units)
  }
}

let decoderUtf16Le = utf16With(false)
let decoderUtf16Be = utf16With(true)

let decoderUtf16: CharsetDecoder = bytes => {
  // BOM sniffing; defaults to little-endian
  if (bytes.length >= 2 && bytes[0] === 0xfe && bytes[1] === 0xff) return decoderUtf16Be(bytes.subarray(2))
  if (bytes.length >= 2 && bytes[0] === 0xff && bytes[1] === 0xfe) return decoderUtf16Le(bytes.subarray(2))
  return decoderUtf16Le(bytes)
}

let decoderUtf7: CharsetDecoder = bytes => {
  let result = ''
  let byteCount = 0
  let inB64 = false
  let utf16Units: number[] = []
  let pendingByte: number | undefined = undefined
  let b64Bytes = 0

  let addUtf16Bytes = (nBytes: number) => {
    for (let i = 0; i < nBytes; i++) {
      let byte = (b64Bytes >>> (8 * i)) & 0xff
      if (pendingByte !== undefined) {
        utf16Units.push((pendingByte << 8) | byte)
        pendingByte = undefined
      } else {
        pendingByte = byte
      }
    }
  }

  for (let i = 0; i < bytes.length; i++) {
    let byte = bytes[i]
    if (inB64) {
      let val = base64Val(byteCount, byte)
      if (val < 0x01ffffff) {
        byteCount = (byteCount + 1) & 3
        if (byteCount === 1) {
          b64Bytes = val
        } else {
          b64Bytes |= val
          if (byteCount === 0) addUtf16Bytes(3)
        }
      } else {
        if (byteCount === 1 || byteCount === 2) addUtf16Bytes(1)
        else if (byteCount === 3) addUtf16Bytes(2)

        if (utf16Units.length > 0) {
          result += decodeUtf16Units(utf16Units)
          utf16Units = []
        } else if (byteCount > 0 || pendingByte !== undefined) {
          result += REPLACEMENT_CHARACTER
        } else {
          result += '+'
          result += String.fromCharCode(byte)
        }

        pendingByte = undefined
        byteCount = 0
        inB64 = false
      }
    } else if (byte === 0x2b /* + */) {
      inB64 = true
    } else {
      result += String.fromCharCode(byte)
    }
  }

  return result
}

let decoderXUserDefined: CharsetDecoder = bytes => {
  let result = ''
  for (let i = 0; i < bytes.length; i++) {
    let byte = bytes[i]
    result += byte < 0x80 ? String.fromCharCode(byte) : String.fromCharCode(0xf780 + byte - 0x80)
  }
  return result
}

let decoderReplacement: CharsetDecoder = bytes => {
  // WHATWG replacement encoding: any non-empty input decodes to a single U+FFFD
  return bytes.length > 0 ? REPLACEMENT_CHARACTER : ''
}

let iso_8859_2 = singleByte(tables.ISO_8859_2)
let iso_8859_3 = singleByte(tables.ISO_8859_3)
let iso_8859_4 = singleByte(tables.ISO_8859_4)
let iso_8859_5 = singleByte(tables.ISO_8859_5)
let iso_8859_6 = singleByte(tables.ISO_8859_6)
let iso_8859_7 = singleByte(tables.ISO_8859_7)
let iso_8859_8 = singleByte(tables.ISO_8859_8)
let iso_8859_9 = singleByte(tables.ISO_8859_9)
let iso_8859_10 = singleByte(tables.ISO_8859_10)
let iso_8859_13 = singleByte(tables.ISO_8859_13)
let iso_8859_14 = singleByte(tables.ISO_8859_14)
let iso_8859_15 = singleByte(tables.ISO_8859_15)
let iso_8859_16 = singleByte(tables.ISO_8859_16)
let ibm850 = singleByte(tables.IBM850)
let koi8_r = singleByte(tables.KOI8_R)
let koi8_u = singleByte(tables.KOI8_U)
let tis_620 = singleByte(tables.TIS_620)
let cp1250 = singleByte(tables.CP1250)
let cp1251 = singleByte(tables.CP1251)
let cp1252 = singleByte(tables.CP1252)
let cp1253 = singleByte(tables.CP1253)
let cp1254 = singleByte(tables.CP1254)
let cp1255 = singleByte(tables.CP1255)
let cp1256 = singleByte(tables.CP1256)
let cp1257 = singleByte(tables.CP1257)
let cp1258 = singleByte(tables.CP1258)
let macintosh = singleByte(tables.MACINTOSH)
let shift_jis = whatwg('shift_jis')
let big5 = whatwg('big5')
let euc_jp = whatwg('euc-jp')
let euc_kr = whatwg('euc-kr')
let gb18030 = whatwg('gb18030')
let gbk = whatwg('gbk')
let iso2022_jp = whatwg('iso-2022-jp')
let windows874 = whatwg('windows-874')
let ibm866 = whatwg('ibm866')
let x_mac_cyrillic = whatwg('x-mac-cyrillic')

// Mirrors mail-parser's charset map (src/decoders/charsets/map.rs)
let charsetMap: { [name: string]: CharsetDecoder } = {
  '850': ibm850,
  '866': ibm866,
  'ansi_x3.4_1968': cp1252,
  'arabic': iso_8859_6,
  'ascii': cp1252,
  'asmo_708': iso_8859_6,
  'big5': big5,
  'big5_hkscs': big5,
  'chinese': gbk,
  'cn_big5': big5,
  'cp1250': cp1250,
  'cp1251': cp1251,
  'cp1252': cp1252,
  'cp1253': cp1253,
  'cp1254': cp1254,
  'cp1255': cp1255,
  'cp1256': cp1256,
  'cp1257': cp1257,
  'cp1258': cp1258,
  'cp819': cp1252,
  'cp850': ibm850,
  'cp866': ibm866,
  'cp936': gbk,
  'csbig5': big5,
  'cseuckr': euc_kr,
  'cseucpkdfmtjapanese': euc_jp,
  'csgb18030': gb18030,
  'csgb2312': gbk,
  'csgbk': gbk,
  'csibm866': ibm866,
  'csiso2022jp': iso2022_jp,
  'csiso2022kr': decoderReplacement,
  'csiso58gb231280': gbk,
  'csiso885913': iso_8859_13,
  'csiso885914': iso_8859_14,
  'csiso885915': iso_8859_15,
  'csiso885916': iso_8859_16,
  'csiso88596e': iso_8859_6,
  'csiso88596i': iso_8859_6,
  'csiso88598e': iso_8859_8,
  'csiso88598i': iso_8859_8,
  'csisolatin1': cp1252,
  'csisolatin2': iso_8859_2,
  'csisolatin3': iso_8859_3,
  'csisolatin4': iso_8859_4,
  'csisolatin5': iso_8859_9,
  'csisolatin6': iso_8859_10,
  'csisolatin9': iso_8859_15,
  'csisolatinarabic': iso_8859_6,
  'csisolatincyrillic': iso_8859_5,
  'csisolatingreek': iso_8859_7,
  'csisolatinhebrew': iso_8859_8,
  'cskoi8r': koi8_r,
  'cskoi8u': koi8_u,
  'csksc56011987': euc_kr,
  'csmacintosh': macintosh,
  'cspc850multilingual': ibm850,
  'csshiftjis': shift_jis,
  'cstis620': tis_620,
  'csunicode': decoderUtf16,
  'csutf16': decoderUtf16,
  'csutf16be': decoderUtf16Be,
  'csutf16le': decoderUtf16Le,
  'csutf7': decoderUtf7,
  'cswindows1250': cp1250,
  'cswindows1251': cp1251,
  'cswindows1252': cp1252,
  'cswindows1253': cp1253,
  'cswindows1254': cp1254,
  'cswindows1255': cp1255,
  'cswindows1256': cp1256,
  'cswindows1257': cp1257,
  'cswindows1258': cp1258,
  'cswindows874': windows874,
  'cyrillic': iso_8859_5,
  'dos_874': windows874,
  'ecma_114': iso_8859_6,
  'ecma_118': iso_8859_7,
  'elot_928': iso_8859_7,
  'euc_jp': euc_jp,
  'euc_kr': euc_kr,
  'extended_unix_code_packed_format_for_japanese': euc_jp,
  'gb18030': gb18030,
  'gb2312': gb18030,
  'gb_2312': gbk,
  'gb_2312_80': gbk,
  'gbk': gbk,
  'greek': iso_8859_7,
  'greek8': iso_8859_7,
  'hebrew': iso_8859_8,
  'hz_gb_2312': decoderReplacement,
  'ibm819': cp1252,
  'ibm850': ibm850,
  'ibm866': ibm866,
  'iso88591': cp1252,
  'iso885910': iso_8859_10,
  'iso885911': tis_620,
  'iso885913': iso_8859_13,
  'iso885914': iso_8859_14,
  'iso885915': iso_8859_15,
  'iso88592': iso_8859_2,
  'iso88593': iso_8859_3,
  'iso88594': iso_8859_4,
  'iso88595': iso_8859_5,
  'iso88596': iso_8859_6,
  'iso88597': iso_8859_7,
  'iso88598': iso_8859_8,
  'iso88599': iso_8859_9,
  'iso8859_1': cp1252,
  'iso8859_10': iso_8859_10,
  'iso8859_11': tis_620,
  'iso8859_13': iso_8859_13,
  'iso8859_14': iso_8859_14,
  'iso8859_15': iso_8859_15,
  'iso8859_2': iso_8859_2,
  'iso8859_3': iso_8859_3,
  'iso8859_4': iso_8859_4,
  'iso8859_5': iso_8859_5,
  'iso8859_6': iso_8859_6,
  'iso8859_7': iso_8859_7,
  'iso8859_8': iso_8859_8,
  'iso8859_9': iso_8859_9,
  'iso_10646_ucs_2': decoderUtf16,
  'iso_2022_cn': decoderReplacement,
  'iso_2022_cn_ext': decoderReplacement,
  'iso_2022_jp': iso2022_jp,
  'iso_2022_kr': decoderReplacement,
  'iso_8859_1': cp1252,
  'iso_8859_10': iso_8859_10,
  'iso_8859_10:1992': iso_8859_10,
  'iso_8859_11': tis_620,
  'iso_8859_13': iso_8859_13,
  'iso_8859_14': iso_8859_14,
  'iso_8859_14:1998': iso_8859_14,
  'iso_8859_15': iso_8859_15,
  'iso_8859_16': iso_8859_16,
  'iso_8859_16:2001': iso_8859_16,
  'iso_8859_1:1987': cp1252,
  'iso_8859_2': iso_8859_2,
  'iso_8859_2:1987': iso_8859_2,
  'iso_8859_3': iso_8859_3,
  'iso_8859_3:1988': iso_8859_3,
  'iso_8859_4': iso_8859_4,
  'iso_8859_4:1988': iso_8859_4,
  'iso_8859_5': iso_8859_5,
  'iso_8859_5:1988': iso_8859_5,
  'iso_8859_6': iso_8859_6,
  'iso_8859_6:1987': iso_8859_6,
  'iso_8859_6_e': iso_8859_6,
  'iso_8859_6_i': iso_8859_6,
  'iso_8859_7': iso_8859_7,
  'iso_8859_7:1987': iso_8859_7,
  'iso_8859_8': iso_8859_8,
  'iso_8859_8:1988': iso_8859_8,
  'iso_8859_8_e': iso_8859_8,
  'iso_8859_8_i': iso_8859_8,
  'iso_8859_9': iso_8859_9,
  'iso_8859_9:1989': iso_8859_9,
  'iso_celtic': iso_8859_14,
  'iso_ir_100': cp1252,
  'iso_ir_101': iso_8859_2,
  'iso_ir_109': iso_8859_3,
  'iso_ir_110': iso_8859_4,
  'iso_ir_126': iso_8859_7,
  'iso_ir_127': iso_8859_6,
  'iso_ir_138': iso_8859_8,
  'iso_ir_144': iso_8859_5,
  'iso_ir_148': iso_8859_9,
  'iso_ir_149': euc_kr,
  'iso_ir_157': iso_8859_10,
  'iso_ir_199': iso_8859_14,
  'iso_ir_226': iso_8859_16,
  'iso_ir_58': gbk,
  'koi': koi8_r,
  'koi8': koi8_r,
  'koi8_r': koi8_r,
  'koi8_ru': koi8_u,
  'koi8_u': koi8_u,
  'korean': euc_kr,
  'ks_c_5601_1987': euc_kr,
  'ks_c_5601_1989': euc_kr,
  'ksc5601': euc_kr,
  'ksc_5601': euc_kr,
  'l1': cp1252,
  'l10': iso_8859_16,
  'l2': iso_8859_2,
  'l3': iso_8859_3,
  'l4': iso_8859_4,
  'l5': iso_8859_9,
  'l6': iso_8859_10,
  'l8': iso_8859_14,
  'l9': iso_8859_15,
  'latin1': cp1252,
  'latin10': iso_8859_16,
  'latin2': iso_8859_2,
  'latin3': iso_8859_3,
  'latin4': iso_8859_4,
  'latin5': iso_8859_9,
  'latin6': iso_8859_10,
  'latin8': iso_8859_14,
  'latin_9': iso_8859_15,
  'logical': iso_8859_8,
  'mac': macintosh,
  'macintosh': macintosh,
  'ms932': shift_jis,
  'ms936': gbk,
  'ms_kanji': shift_jis,
  'replacement': decoderReplacement,
  'shift_jis': shift_jis,
  'sjis': shift_jis,
  'sun_eu_greek': iso_8859_7,
  'tis_620': tis_620,
  'ucs_2': decoderUtf16,
  'unicode': decoderUtf16,
  'unicodefeff': decoderUtf16,
  'unicodefffe': decoderUtf16Be,
  'us_ascii': cp1252,
  'utf_16': decoderUtf16,
  'utf_16be': decoderUtf16Be,
  'utf_16le': decoderUtf16Le,
  'utf_7': decoderUtf7,
  'visual': iso_8859_8,
  'windows_1250': cp1250,
  'windows_1251': cp1251,
  'windows_1252': cp1252,
  'windows_1253': cp1253,
  'windows_1254': cp1254,
  'windows_1255': cp1255,
  'windows_1256': cp1256,
  'windows_1257': cp1257,
  'windows_1258': cp1258,
  'windows_31j': shift_jis,
  'windows_874': windows874,
  'windows_936': gbk,
  'windows_949': euc_kr,
  'x_cp1250': cp1250,
  'x_cp1251': cp1251,
  'x_cp1252': cp1252,
  'x_cp1253': cp1253,
  'x_cp1254': cp1254,
  'x_cp1255': cp1255,
  'x_cp1256': cp1256,
  'x_cp1257': cp1257,
  'x_cp1258': cp1258,
  'x_euc_jp': euc_jp,
  'x_gbk': gbk,
  'x_mac_cyrillic': x_mac_cyrillic,
  'x_mac_roman': macintosh,
  'x_mac_ukrainian': x_mac_cyrillic,
  'x_sjis': shift_jis,
  'x_user_defined': decoderXUserDefined,
}

/**
 * Returns a decoder for the given charset label, or undefined when the charset
 * is unknown (callers fall back to lossy UTF-8, matching mail-parser).
 * Note that UTF-8 itself intentionally has no decoder here.
 */
export let charsetDecoder = (charset: string): CharsetDecoder | undefined => {
  // Labels longer than the longest known key are truncated before lookup,
  // matching mail-parser's fixed-size buffer.
  let normalized = ''
  for (let i = 0; i < charset.length && i < 45; i++) {
    let ch = charset[i]
    if (ch >= 'A' && ch <= 'Z') normalized += ch.toLowerCase()
    else if (ch === '-') normalized += '_'
    else normalized += ch
  }
  return Object.prototype.hasOwnProperty.call(charsetMap, normalized) ? charsetMap[normalized] : undefined
}
