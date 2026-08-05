/*
 * HTML to text and text to HTML conversion, used when a message only provides
 * one of the two body forms.
 *
 * Ported from stalwartlabs/mail-parser (src/decoders/html.rs)
 * SPDX-FileCopyrightText: 2020 Stalwart Labs LLC <hello@stalw.art>
 * SPDX-License-Identifier: Apache-2.0 OR MIT
 *
 * Named entity support covers the common HTML entities; numeric character
 * references are fully supported.
 */

const REPLACEMENT_CHARACTER = '�'

let entities: { [name: string]: number } = {
  'AElig': 198, 'AMP': 38, 'Aacute': 193, 'Acirc': 194, 'Agrave': 192, 'Aring': 197,
  'Atilde': 195, 'Auml': 196, 'COPY': 169, 'Ccedil': 199, 'ETH': 208, 'Eacute': 201,
  'Ecirc': 202, 'Egrave': 200, 'Euml': 203, 'GT': 62, 'Iacute': 205, 'Icirc': 206,
  'Igrave': 204, 'Iuml': 207, 'LT': 60, 'Ntilde': 209, 'Oacute': 211, 'Ocirc': 212,
  'Ograve': 210, 'Oslash': 216, 'Otilde': 213, 'Ouml': 214, 'QUOT': 34, 'REG': 174,
  'THORN': 222, 'Uacute': 218, 'Ucirc': 219, 'Ugrave': 217, 'Uuml': 220, 'Yacute': 221,
  'aacute': 225, 'acirc': 226, 'acute': 180, 'aelig': 230, 'agrave': 224, 'amp': 38,
  'apos': 39, 'aring': 229, 'atilde': 227, 'auml': 228, 'brvbar': 166, 'ccedil': 231,
  'cedil': 184, 'cent': 162, 'copy': 169, 'curren': 164, 'deg': 176, 'divide': 247,
  'eacute': 233, 'ecirc': 234, 'egrave': 232, 'eth': 240, 'euml': 235, 'euro': 8364,
  'frac12': 189, 'frac14': 188, 'frac34': 190, 'gt': 62, 'iacute': 237, 'icirc': 238,
  'iexcl': 161, 'igrave': 236, 'iquest': 191, 'iuml': 239, 'laquo': 171, 'lt': 60,
  'macr': 175, 'micro': 181, 'middot': 183, 'nbsp': 160, 'not': 172, 'ntilde': 241,
  'oacute': 243, 'ocirc': 244, 'ograve': 242, 'ordf': 170, 'ordm': 186, 'oslash': 248,
  'otilde': 245, 'ouml': 246, 'para': 182, 'plusmn': 177, 'pound': 163, 'quot': 34,
  'raquo': 187, 'reg': 174, 'sect': 167, 'shy': 173, 'sup1': 185, 'sup2': 178,
  'sup3': 179, 'szlig': 223, 'thorn': 254, 'times': 215, 'uacute': 250, 'ucirc': 251,
  'ugrave': 249, 'uml': 168, 'uuml': 252, 'yacute': 253, 'yen': 165, 'yuml': 255,
  'ndash': 8211, 'mdash': 8212, 'lsquo': 8216, 'rsquo': 8217, 'sbquo': 8218,
  'ldquo': 8220, 'rdquo': 8221, 'bdquo': 8222, 'dagger': 8224, 'Dagger': 8225,
  'bull': 8226, 'hellip': 8230, 'permil': 8240, 'prime': 8242, 'Prime': 8243,
  'lsaquo': 8249, 'rsaquo': 8250, 'oline': 8254, 'frasl': 8260, 'trade': 8482,
  'larr': 8592, 'uarr': 8593, 'rarr': 8594, 'darr': 8595, 'harr': 8596,
  'minus': 8722, 'lowast': 8727, 'radic': 8730, 'infin': 8734, 'ne': 8800,
  'le': 8804, 'ge': 8805, 'sum': 8721, 'prod': 8719, 'int': 8747, 'asymp': 8776,
  'equiv': 8801, 'oplus': 8853, 'otimes': 8855, 'perp': 8869, 'sdot': 8901,
  'alpha': 945, 'beta': 946, 'gamma': 947, 'delta': 948, 'epsilon': 949, 'zeta': 950,
  'eta': 951, 'theta': 952, 'iota': 953, 'kappa': 954, 'lambda': 955, 'mu': 956,
  'nu': 957, 'xi': 958, 'omicron': 959, 'pi': 960, 'rho': 961, 'sigmaf': 962,
  'sigma': 963, 'tau': 964, 'upsilon': 965, 'phi': 966, 'chi': 967, 'psi': 968,
  'omega': 969, 'Alpha': 913, 'Beta': 914, 'Gamma': 915, 'Delta': 916, 'Epsilon': 917,
  'Zeta': 918, 'Eta': 919, 'Theta': 920, 'Iota': 921, 'Kappa': 922, 'Lambda': 923,
  'Mu': 924, 'Nu': 925, 'Xi': 926, 'Omicron': 927, 'Pi': 928, 'Rho': 929,
  'Sigma': 931, 'Tau': 932, 'Upsilon': 933, 'Phi': 934, 'Chi': 935, 'Psi': 936,
  'Omega': 937, 'crarr': 8629, 'lceil': 8968, 'rceil': 8969, 'lfloor': 8970,
  'rfloor': 8971, 'lang': 9001, 'rang': 9002, 'loz': 9674, 'spades': 9824,
  'clubs': 9827, 'hearts': 9829, 'diams': 9830, 'ensp': 8194, 'emsp': 8195,
  'thinsp': 8201, 'zwnj': 8204, 'zwj': 8205, 'lrm': 8206, 'rlm': 8207,
  'OElig': 338, 'oelig': 339, 'Scaron': 352, 'scaron': 353, 'Yuml': 376,
  'fnof': 402, 'circ': 710, 'tilde': 732,
}

let charFromCode = (code: number): string => {
  // Mirrors Rust's char::from_u32: surrogates and out-of-range become U+FFFD
  if (code > 0x10ffff || (code >= 0xd800 && code <= 0xdfff)) return REPLACEMENT_CHARACTER
  return String.fromCodePoint(code)
}

let addHtmlToken = (result: string[], token: string, addSpace: boolean): void => {
  if (addSpace) result.push(' ')

  if (token.length >= 2 && token[0] === '&' && token[token.length - 1] === ';') {
    let entity = token.substring(1, token.length - 1)
    let entityCode: number | undefined
    if (entity.length > 1 && entity[0] === '#') {
      let code = entity.substring(1)
      let radix = 10
      if (code.length > 1 && (code[0] === 'x' || code[0] === 'X')) {
        code = code.substring(1)
        radix = 16
      }
      // Mirrors u32::from_str_radix: optional '+', digits of the radix, 32-bit range
      let valid = radix === 16 ? /^\+?[0-9a-fA-F]+$/.test(code) : /^\+?[0-9]+$/.test(code)
      entityCode = valid ? parseInt(code, radix) : undefined
      if (entityCode !== undefined && entityCode > 0xffffffff) entityCode = undefined
    } else {
      entityCode = Object.prototype.hasOwnProperty.call(entities, entity) ? entities[entity] : undefined
    }

    if (entityCode !== undefined) {
      result.push(charFromCode(entityCode))
      return
    }
  }

  result.push(token)
}

/** Extracts readable text from an HTML document */
export let htmlToText = (input: string): string => {
  let result: string[] = []

  let inTag = false
  let inHead = false
  let inStyle = false
  let inScript = false
  let inTemplate = false
  let inComment = false

  let isTokenStart = true
  let isAfterSpace = false
  let isTagClose = false
  let isNewLine = true

  let tokenStart = 0
  let tokenEnd = 0

  let tagTokenPos = 0
  let commentPos = 0

  for (let pos = 0; pos < input.length; pos++) {
    let ch = input[pos]
    if (!inComment) {
      fallthrough: {
        if (ch === '<') {
          if (!inTag && !inHead && !inStyle && !inScript && !inTemplate && !isTokenStart) {
            addHtmlToken(result, input.substring(tokenStart, tokenEnd + 1), isAfterSpace)
            isAfterSpace = false
          }
          tagTokenPos = 0
          inTag = true
          isTokenStart = true
          isTagClose = false
          continue
        } else if (ch === '>' && inTag) {
          if (tagTokenPos === 1) {
            let tag = input.substring(tokenStart, tokenEnd + 1).toLowerCase()
            if (tag === 'br' || (tag === 'p' && isTagClose)) {
              result.push('\n')
              isAfterSpace = false
              isNewLine = true
            } else if (tag === 'head') {
              inHead = !isTagClose
            } else if (tag === 'style') {
              inStyle = !isTagClose
            } else if (tag === 'script') {
              inScript = !isTagClose
            } else if (tag === 'template') {
              inTemplate = !isTagClose
            }
          }
          inTag = false
          isTokenStart = true
          continue
        } else if (ch === '/' && inTag) {
          if (tagTokenPos === 0) isTagClose = true
          continue
        } else if (ch === '!' && inTag && tagTokenPos === 0) {
          if (input.substring(pos + 1, pos + 3) === '--') {
            inComment = true
            continue
          }
        } else if (ch === ' ' || ch === '\t' || ch === '\r' || ch === '\n') {
          if (!inTag && !inHead && !inStyle && !inScript && !inTemplate) {
            if (!isTokenStart) {
              addHtmlToken(result, input.substring(tokenStart, tokenEnd + 1), isAfterSpace && !isNewLine)
              isNewLine = false
            }
            isAfterSpace = true
          }
          isTokenStart = true
          continue
        } else if (ch === '&' && !inTag && !isTokenStart && !inHead) {
          if (inStyle || inScript || inTemplate) continue
          addHtmlToken(result, input.substring(tokenStart, tokenEnd + 1), isAfterSpace && !isNewLine)
          isNewLine = false
          isTokenStart = true
          isAfterSpace = false
        } else if (ch === ';' && !inTag && !isTokenStart && !inHead) {
          if (inStyle || inScript || inTemplate) continue
          addHtmlToken(result, input.substring(tokenStart, pos + 1), isAfterSpace && !isNewLine)
          isTokenStart = true
          isAfterSpace = false
          isNewLine = false
          continue
        }
        break fallthrough
      }

      if (isTokenStart) {
        tokenStart = pos
        isTokenStart = false
        if (inTag) tagTokenPos++
      }
      tokenEnd = pos
    } else {
      if (ch === '-') {
        commentPos++
      } else if (ch === '>' && commentPos === 2) {
        commentPos = 0
        inComment = false
        inTag = false
        isTokenStart = true
      } else {
        commentPos = 0
      }
    }
  }

  if (!inTag && !isTokenStart && !inHead && !inStyle && !inScript && !inTemplate) {
    addHtmlToken(result, input.substring(tokenStart, tokenEnd + 1), isAfterSpace && !isNewLine)
  }

  return result.join('')
}

/** Wraps plain text in a minimal HTML document */
export let textToHtml = (input: string): string => {
  let result = '<html><body>'
  for (let i = 0; i < input.length; i++) {
    let ch = input[i]
    if (ch === '\n') result += '<br/>'
    else if (ch === '<') result += '&lt;'
    else if (ch === '\r') { /* skipped */ }
    else result += ch
  }
  return result + '</body></html>'
}
