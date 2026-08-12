/*
 * RFC5322 address field parsing (From, To, Cc, Bcc, Reply-To, ... and the
 * RFC2369 List-* fields).
 *
 * Ported from stalwartlabs/mail-parser (src/parsers/fields/address.rs)
 * SPDX-FileCopyrightText: 2020 Stalwart Labs LLC <hello@stalw.art>
 * SPDX-License-Identifier: Apache-2.0 OR MIT
 */
import { decodeUtf8Lossy } from './charsets'
import { decodeRfc2047 } from './decoders'
import { MessageStream } from './stream'
import { Group, HeaderValue, Mailbox } from './types'

const LF = 0x0a

const enum AddressState {
  Address,
  Name,
  Quote,
  Comment,
}

let concatTokens = (tokens: string[]): string => {
  let result = tokens.length === 1 ? tokens[0] : tokens.join('')
  tokens.length = 0
  return result
}

/**
 * Parses an address header into either a flat list of mailboxes or, when the
 * header uses RFC5322 group syntax, a list of groups.
 */
export let parseAddress = (stream: MessageStream): HeaderValue => {
  let tokenStart = 0
  let tokenEnd = 0

  let isTokenEmail = false
  let isTokenStart = true
  let isEscaped = false
  let lastIsEncoded = true

  let nameTokens: string[] = []
  let mailTokens: string[] = []
  let commentTokens: string[] = []

  let state = AddressState.Name
  let stateStack: AddressState[] = []

  let addresses: Mailbox[] = []
  let groupName: string | undefined = undefined
  let groupComment: string | undefined = undefined
  let result: Group[] = []

  let popState = (): AddressState => {
    let popped = stateStack.pop()
    return popped !== undefined ? popped : AddressState.Name
  }

  let addToken = () => {
    if (tokenStart > 0) {
      let token = decodeUtf8Lossy(stream.bytes(tokenStart - 1, tokenEnd))
      let addSpace = false
      let list: string[]
      if (state === AddressState.Address) {
        list = mailTokens
      } else if (state === AddressState.Name) {
        if (isTokenEmail) {
          list = mailTokens
        } else {
          addSpace = true
          list = nameTokens
        }
      } else if (state === AddressState.Quote) {
        list = nameTokens
      } else {
        addSpace = true
        list = commentTokens
      }

      if (addSpace && list.length > 0) list.push(' ')
      list.push(token)

      tokenStart = 0
      isTokenEmail = false
      isTokenStart = true
      isEscaped = false
      lastIsEncoded = false
    }
  }

  let addRfc2047 = (token: string) => {
    let addSpace = !lastIsEncoded && state !== AddressState.Quote
    let list = state !== AddressState.Comment ? nameTokens : commentTokens
    if (addSpace && list.length > 0) list.push(' ')
    list.push(token)
    lastIsEncoded = true
  }

  let addAddress = () => {
    let hasMail = mailTokens.length > 0
    let hasName = nameTokens.length > 0
    let hasComment = commentTokens.length > 0

    if (hasMail && hasName && hasComment) {
      addresses.push(new Mailbox(
        `${concatTokens(nameTokens)} (${concatTokens(commentTokens)})`,
        concatTokens(mailTokens)
      ))
    } else if (hasName && hasMail) {
      addresses.push(new Mailbox(concatTokens(nameTokens), concatTokens(mailTokens)))
    } else if (hasMail && hasComment) {
      addresses.push(new Mailbox(concatTokens(commentTokens), concatTokens(mailTokens)))
    } else if (hasMail) {
      addresses.push(new Mailbox(undefined, concatTokens(mailTokens)))
    } else if (hasName && hasComment) {
      addresses.push(new Mailbox(concatTokens(commentTokens), concatTokens(nameTokens)))
    } else if (hasName) {
      addresses.push(new Mailbox(concatTokens(nameTokens), undefined))
    } else if (hasComment) {
      addresses.push(new Mailbox(concatTokens(commentTokens), undefined))
    }
  }

  let addGroupDetails = () => {
    if (nameTokens.length > 0) groupName = concatTokens(nameTokens)
    if (commentTokens.length > 0) groupComment = concatTokens(commentTokens)
    if (mailTokens.length > 0) {
      groupName = groupName !== undefined
        ? `${groupName} ${concatTokens(mailTokens)}`
        : concatTokens(mailTokens)
    }
  }

  let addGroup = () => {
    let hasName = groupName !== undefined
    let hasComment = groupComment !== undefined
    let hasAddresses = addresses.length > 0

    if (hasName && hasAddresses && hasComment) {
      result.push(new Group(`${groupName} (${groupComment})`, addresses))
      groupName = undefined
      groupComment = undefined
      addresses = []
    } else if (hasAddresses && hasName) {
      result.push(new Group(groupName, addresses))
      groupName = undefined
      addresses = []
    } else if (hasAddresses) {
      result.push(new Group(groupComment, addresses))
      groupComment = undefined
      addresses = []
    } else if (hasName) {
      result.push(new Group(groupName, []))
      groupName = undefined
    }
  }

  let ch: number | undefined
  while ((ch = stream.next()) !== undefined) {
    accumulate: {
      if (ch === LF) {
        addToken()
        if (state === AddressState.Quote) {
          if (stream.peekNextIsSpace()) continue
          else break
        }
        if (stream.tryNextIsSpace()) {
          if (!isTokenStart) isTokenStart = true
          continue
        } else {
          break
        }
      } else if (ch === 0x5c /* \ */ && state !== AddressState.Name && !isEscaped) {
        if (tokenStart > 0) {
          if (state === AddressState.Quote) tokenEnd = stream.offset() - 1
          addToken()
        }
        isEscaped = true
        continue
      } else if (ch === 0x2c /* , */ && state === AddressState.Name) {
        addToken()
        addAddress()
        continue
      } else if (ch === 0x3c /* < */ && state === AddressState.Name) {
        isTokenEmail = false
        addToken()
        stateStack.push(AddressState.Name)
        state = AddressState.Address
        continue
      } else if (ch === 0x3e /* > */ && state === AddressState.Address) {
        addToken()
        state = popState()
        continue
      } else if (ch === 0x22 /* " */ && !isEscaped) {
        if (state === AddressState.Name) {
          stateStack.push(AddressState.Name)
          state = AddressState.Quote
          addToken()
          continue
        } else if (state === AddressState.Quote) {
          addToken()
          state = popState()
          continue
        }
      } else if (ch === 0x40 /* @ */ && state === AddressState.Name) {
        isTokenEmail = true
      } else if (ch === 0x3d /* = */ && isTokenStart && !isEscaped && stream.peekChar(0x3f)) {
        stream.checkpoint()
        let token = decodeRfc2047(stream)
        if (token !== undefined) {
          addToken()
          addRfc2047(token)
          continue
        }
        stream.restore()
      } else if (ch === 0x20 || ch === 0x09 /* space, tab */) {
        if (!isTokenStart) isTokenStart = true
        if (isEscaped) isEscaped = false
        if (state === AddressState.Quote) {
          if (tokenStart === 0) {
            tokenStart = stream.offset()
            tokenEnd = tokenStart
          } else {
            tokenEnd = stream.offset()
          }
        }
        continue
      } else if (ch === 0x0d /* \r */) {
        continue
      } else if (ch === 0x28 /* ( */ && state !== AddressState.Quote && !isEscaped) {
        stateStack.push(state)
        if (state !== AddressState.Comment) {
          addToken()
          state = AddressState.Comment
          lastIsEncoded = false
          continue
        }
      } else if (ch === 0x29 /* ) */ && state === AddressState.Comment && !isEscaped) {
        let newState = popState()
        if (state !== newState) {
          addToken()
          state = newState
          lastIsEncoded = false
          continue
        }
      } else if (ch === 0x3a /* : */ && state === AddressState.Name && !isEscaped) {
        addGroup()
        addToken()
        addGroupDetails()
        continue
      } else if (ch === 0x3b /* ; */ && state === AddressState.Name) {
        addToken()
        addAddress()
        addGroup()
        continue
      }
      break accumulate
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

  addAddress()

  if (groupName !== undefined || result.length > 0) {
    addGroup()
    return { kind: 'address', value: { kind: 'group', value: result } }
  } else if (addresses.length > 0) {
    return { kind: 'address', value: { kind: 'list', value: addresses } }
  } else {
    return { kind: 'empty' }
  }
}

/** Returns the local part of an address, or undefined when it has none */
export let parseAddressLocalPart = (addr: string): string | undefined => {
  for (let i = 0; i < addr.length; i++) {
    let ch = addr.charCodeAt(i)
    if (ch === 0x40 /* @ */) {
      return i > 0 && i + 1 < addr.length ? addr.substring(0, i) : undefined
    } else if (ch > 0x7f) {
      return undefined
    }
  }
  return undefined
}

/** Returns the domain of an address, or undefined when it has none */
export let parseAddressDomain = (addr: string): string | undefined => {
  for (let i = 0; i < addr.length; i++) {
    let ch = addr.charCodeAt(i)
    if (ch === 0x40 /* @ */) {
      return i > 0 && i + 1 < addr.length ? addr.substring(i + 1) : undefined
    } else if (ch > 0x7f) {
      return undefined
    }
  }
  return undefined
}

/**
 * Parses a single email address string into its display name, local part, and domain.
 * Supports formats like `local@domain`, `<local@domain>`, and `Name <local@domain>`.
 */
export let parseEmailAddress = (input: string): { name?: string; local: string; domain: string } | undefined => {
  let s = input.trim()
  let name: string | undefined
  let addr: string

  // Handle angle-bracket forms: <addr> or Name <addr>
  let ltIdx = s.indexOf('<')
  if (ltIdx !== -1) {
    let gtIdx = s.indexOf('>', ltIdx + 1)
    if (gtIdx !== -1) {
      addr = s.substring(ltIdx + 1, gtIdx).trim()
      let prefix = s.substring(0, ltIdx).trim()
      if (prefix.length > 0) name = prefix
    } else {
      addr = s
    }
  } else {
    addr = s
  }

  let atIdx = addr.indexOf('@')
  if (atIdx <= 0 || atIdx >= addr.length - 1) return undefined

  return {
    name,
    local: addr.substring(0, atIdx),
    domain: addr.substring(atIdx + 1),
  }
}
