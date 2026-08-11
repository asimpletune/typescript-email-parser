/*
 * The strict RFC5322 layer.
 *
 * This is the PEG-grammar parser: it validates a message against the full
 * RFC5322 grammar (including the obsolete syntax of section 4) and extracts
 * the trace/resent field *blocks*, which is the one thing the tolerant MIME
 * parser does not model.
 *
 * It is roughly 130x slower than the MIME parser and requires CRLF line
 * endings, so it is not on the default path -- see `Email.parseStrict`.
 *
 * Its practical value is validation: 82 of the 107 corpus messages conform.
 * The trace blocks it extracts require the trace fields to be contiguous at
 * the start of the header block, which real messages rarely satisfy.
 */
import { ASTKinds as K, Parser, addr_spec, address, address_list, address_list_1, date_time, day_of_week, fields_$0, group, hour, mailbox, mailbox_list, minute, name_addr, obs_addr_list, obs_fields, path, received, received_token, second, trace, year, zone, ASTNodeIntf } from './email.parser'
import {
  DateTime, Group, Mailbox, ObsoleteTraceField, OptionalField, PrependedFieldBlock,
  ReceivedToken, ResentField, TraceField,
} from './mime/types'

type Address = Mailbox | Group
type NonemptyList<T> = [T, ...T[]]

/**
 * Flattens a parse-tree node into the source text it matched.
 *
 * Exported because the generated parser (src/email.parser.ts) imports it --
 * the grammar emits computed fields that call it.
 */
export let concat = (obj: any, ignore: Set<string> = new Set()): string => {
  ignore.add('kind')
  if (obj === null) return ''
  else if (typeof obj === 'string') {
    return obj
  } else if (obj instanceof Array) {
    return obj.map(el => concat(el, ignore)).join('')
  } else if (Util.isObject(obj)) {
    return Object.keys(obj).filter(k => !ignore.has(k)).sort().map(name => concat(obj[name], ignore)).join('')
  } else {
    throw new Error(`Unexpected type passed to 'concat': ${JSON.stringify(obj)}`)
  }
}

/**
 * Parses `input` against the strict RFC5322 grammar.
 *
 * Returns the trace/resent field blocks when the grammar matches the whole
 * input, or undefined when it does not -- which makes this a genuine RFC5322
 * validity check. Note that the grammar requires CRLF line endings, so an
 * LF-only message is not valid RFC5322 and returns undefined here.
 */
export let parseStrict = (input: string): PrependedFieldBlock[] | undefined => {
  try {
    let parser = new Parser(input)
    let result = parser.parse()
    // The start rule can match the empty string, so a non-null AST is not
    // enough: the parse only counts if it consumed the entire input.
    if (result.ast === null || parser.mark().overallPos !== input.length) return undefined

    let fields = result.ast.fields
    switch (fields.kind) {
      case K.fields: return Util.prependedFields(fields.prepended)
      case K.obs_fields: return Util.obsoletePrepended(fields)
      default: return undefined
    }
  } catch (error) {
    return undefined
  }
}

export class Util {



  static isObject(val: any) {
    if (val === null) { return false; }
    return ((typeof val === 'function') || (typeof val === 'object'));
  }

  static nonempty<T>(head: T, tail: T[] = []): NonemptyList<T> { return [head, ...tail] }

  // Note: call this before calling `obsoleteFields`
  static obsoletePrepended(fields: obs_fields): PrependedFieldBlock[] {
    let prepended = [] as PrependedFieldBlock[]
    let returnPaths: path[] = []
    let received: received_token[][] = []
    let prependedOpts: OptionalField[] = []
    fields.A.forEach(f => {
      switch (f.kind) {
        case K.obs_optional: {
          prependedOpts.push({ name: concat(f.A), body: concat(f.D).trim() })
          break
        }
        case K.obs_return: returnPaths.push(f.D); break
        case K.obs_received: received.push(f.D); break
        case K.obs_resent_date: {
          prepended.push({
            kind: 'ResentFieldBlock',
            resent: [{ resent_date: Convert.dateTime(f.D), kind: "resent_date" }]
          })
          break
        }
        case K.obs_resent_from: {
          prepended.push({
            kind: 'ResentFieldBlock',
            resent: [{ resent_from: Util.fromMailboxList(f.D), kind: "resent_from" }]
          })
          break
        }
        case K.obs_resent_send: {
          prepended.push({
            kind: 'ResentFieldBlock',
            resent: [{ resent_sender: Convert.mailbox(f.D), kind: "resent_sender" }]
          })
          break
        }
        case K.obs_resent_rply: {
          prepended.push({
            kind: 'ResentFieldBlock',
            resent: [{ resent_reply_to: Util.fromAddressList(f.D), kind: 'resent_reply_to' }]
          })
          break
        }
        case K.obs_resent_to: {
          prepended.push({
            kind: 'ResentFieldBlock',
            resent: [{ resent_to: Util.fromAddressList(f.D), kind: 'resent_to' }]
          })
          break
        }
        case K.obs_resent_cc: {
          prepended.push({
            kind: 'ResentFieldBlock',
            resent: [{ resent_cc: Util.fromAddressList(f.D), kind: 'resent_cc' }]
          })
          break
        }
        case K.obs_resent_bcc: {
          prepended.push({
            kind: 'ResentFieldBlock',
            resent: [{ resent_bcc: Util.addressListOrUndefined(f), kind: 'resent_bcc' }]
          })
          break
        }
        case K.obs_resent_mid: {
          prepended.push({
            kind: 'ResentFieldBlock',
            resent: [{ resent_msg_id: concat(f.C).trim(), kind: 'resent_msg_id' }]
          })
          break
        }
        default: break
      }
    })
    received.forEach(r => {
      let returnPath = returnPaths.shift()
      prepended.push({
        trace: {
          return_path: returnPath ? ((path) => Convert.returnPath(path))(returnPath) : undefined,
          received: Util.fromReceivedToken(r)
        },
        kind: 'ObsoleteTraceFieldBlock',
        optional_fields: prependedOpts,
      })
    })
    return prepended
  }

  static prependedFields(prepended: fields_$0[]): PrependedFieldBlock[] {
    let result: PrependedFieldBlock[] = prepended.map(block => {
      switch (block.kind) {
        // i.e. trace field + optional
        case K.fields_$0_1: return {
          kind: 'TraceFieldBlock',
          trace: Util.fromTrace(block.trace),
          optional_fields: block.optional_fields
            .map(optField => { return { name: concat(optField.name), body: concat(optField.body).trim() } })
        }
        // i.e. resent field block
        case K.fields_$0_2:
          let resentFields: ResentField[] = block.resent_field_block.map(resentField => {
            switch (resentField.kind) {
              case K.resent_date: return { resent_date: Convert.dateTime(resentField.C), kind: "resent_date" }
              case K.resent_from: return { resent_from: Util.fromMailboxList(resentField.C), kind: "resent_from" }
              case K.resent_sender: return { resent_sender: Convert.mailbox(resentField.C), kind: "resent_sender" }
              case K.resent_to: return { resent_to: Util.fromAddressList(resentField.C), kind: "resent_to" }
              case K.resent_cc: return { resent_cc: Util.fromAddressList(resentField.C), kind: "resent_cc" }
              case K.resent_bcc: return { resent_bcc: Util.addressListOrUndefined(resentField.C), kind: "resent_bcc" }
              case K.resent_msg_id: return { resent_msg_id: concat(resentField.C).trim(), kind: "resent_msg_id" }
              default: { const exhaustive: never = resentField; throw new Error(exhaustive) }
            }
          })
          return { kind: 'ResentFieldBlock', resent: resentFields }
        default: { const exhaustive: never = block; throw new Error(exhaustive) }
      }
    })
    return result
  }

  static fromTrace(traceField: trace): TraceField {
    return {
      return_path: traceField.return_path ? ((path) => {
        return Convert.returnPath(path)
      })(traceField.return_path.path) : undefined,

      received: ((received) => {
        let head = Util.fromReceived(received.shift()!)
        let tail = received.map(el => Util.fromReceived(el))
        return this.nonempty(head, tail)
      })(traceField.received)
    }
  }

  static fromReceived(received: received) {
    return {
      date_time: Convert.dateTime(received.date_time),
      received_token: Util.fromReceivedToken(received.received_token)
    }
  }

  static fromReceivedToken(received_tokens: received_token[]): (string | Mailbox)[] {
    return received_tokens.map(received_token => {
      switch (received_token.kind) {
        case K.addr_spec: return Convert.mailbox(received_token)
        case K.angle_addr_1: return Convert.mailbox(received_token.addr_spec)
        case K.obs_angle_addr: return Convert.mailbox(received_token.addr_spec)
        case K.obs_angle_addr: return Convert.mailbox(received_token.addr_spec)
        default: return concat(received_token)
      }
    })
  }

  // TODO: just take this out, it's awful
  static addressListOrUndefined(mbAddressList: address_list | ASTNodeIntf | null) {
    switch (mbAddressList?.kind) {
      case K.address_list_1: return this.fromAddressList(mbAddressList as address_list_1)
      case K.obs_addr_list: return this.fromAddressList(mbAddressList as obs_addr_list)
      default: return undefined
    }
  }

  static fromMailboxList(mailbox_list: mailbox_list): NonemptyList<Mailbox> {
    switch (mailbox_list.kind) {
      case K.mailbox_list_1:
        return [Convert.mailbox(mailbox_list.head), ...mailbox_list.tail.map(el => Convert.mailbox(el.mailbox))]
      case K.obs_mbox_list:
        let tail = mailbox_list.tail.map(el => el.mailbox)
          .filter((el): el is mailbox => el !== null)
          .map(mb => Convert.mailbox(mb))
        return [Convert.mailbox(mailbox_list.head), ...tail]
      default: { const exhaustive: never = mailbox_list; throw new Error(exhaustive) }
    }
  }

  static fromAddressList(address_list: address_list): NonemptyList<Address> {
    switch (address_list.kind) {
      case K.address_list_1:
        return [Util.fromAddress(address_list.head),
        ...address_list.tail.map(el => Util.fromAddress(el.address))]
      case K.obs_addr_list:
        return [Util.fromAddress(address_list.head),
        ...address_list.tail
          .map(el => el.address)
          .filter((el): el is address => el !== null && !('I' in el))
          .map(address => Util.fromAddress(address))]
      default: throw new Error("There should only be 2 types of address_list")
    }
  }

  static fromAddress(address: address): Address {
    switch (address.kind) {
      case K.addr_spec: return Convert.mailbox(address)
      case K.name_addr: return Convert.mailbox(address)
      case K.group: return Convert.group(address)
      default: { const exhaustive: never = address; throw new Error(exhaustive) }
    }
  }
}

/**
 * Converters from the RFC5322 parse tree onto the shared value types.
 *
 * The grammar is parsed separately from the MIME layer, but both produce the
 * same `Mailbox`, `Group` and `DateTime` objects, so `email.from` and
 * `email.message.from()` are directly comparable.
 */
class Convert {

  static group(group: group): Group {
    let addresses = ((): Mailbox[] => {
      if (group.group_list !== null) {
        let group_list = group.group_list
        switch (group_list.kind) {
          // mailbox list, with head/tail
          case K.mailbox_list_1:
            return [Convert.mailbox(group_list.head), ...group_list.tail.map(el => Convert.mailbox(el.mailbox))]
          // obsolete mailbox list, with head/tail
          case K.obs_mbox_list:
            let head = Convert.mailbox(group_list.head)
            let tail = group_list.tail.map(el => el.mailbox)
              .filter((el): el is mailbox => el !== null)
              .map(mb => Convert.mailbox(mb))
            return [head, ...tail]
          // obsolete group list is just CFWS
          case K.obs_group_list: return []
          case K.CFWS_1: return []
          case K.CFWS_2: return []
          default: { const exhaustive: never = group_list; throw new Error(exhaustive) }
        }
      }
      return []
    })()
    return new Group(concat(group.display_name), addresses)
  }

  static mailbox(mb: mailbox): Mailbox {
    switch (mb.kind) {
      case K.addr_spec: return Convert.addrSpec(mb)
      case K.name_addr: return Convert.nameAddr(mb)
      default: { const exhaustive: never = mb; throw Error(exhaustive) }
    }
  }

  static addrSpec(mb: addr_spec, name: string | undefined = undefined): Mailbox {
    return new Mailbox(name, `${concat(mb.local)}@${concat(mb.domain)}`.trim())
  }

  static nameAddr(mb: name_addr): Mailbox {
    let name = mb.name ? concat(mb.name).trim() : undefined
    // name_addr can be either angle_addr_1 or obs_angle_addr, but both have addr_spec
    return Convert.addrSpec(mb.angle_addr.addr_spec, name)
  }

  static returnPath(path: path): Mailbox | undefined {
    switch (path.kind) {
      case K.angle_addr_1: return Convert.mailbox(path.addr_spec)
      case K.obs_angle_addr: return Convert.mailbox(path.addr_spec)
      case K.path_2: return undefined
      default: { const exhaustive: never = path; throw new Error(exhaustive) }
    }
  }

  static dateTime(dt: date_time): DateTime {
    let day = parseInt(dt.D.day.B + (dt.D.day.C || ''), 10)
    let month = MONTHS.indexOf(dt.D.month as string) + 1
    let year = parseInt(Convert.year(dt.D.year), 10)
    // Two-digit years are interpreted as in RFC5322 4.3
    if (year >= 0 && year <= 49) year += 2000
    else if (year >= 50 && year <= 99) year += 1900

    let [tzBeforeGmt, tzHour, tzMinute] = Convert.zone(dt.E.zone)
    let second = Convert.twoDigit(dt.E.time_of_day.D?.second)

    return new DateTime(
      year, month, day,
      parseInt(Convert.twoDigit(dt.E.time_of_day.hour) || '0', 10),
      parseInt(Convert.twoDigit(dt.E.time_of_day.minute) || '0', 10),
      second !== undefined ? parseInt(second, 10) : 0,
      tzBeforeGmt, tzHour, tzMinute
    )
  }

  /** Reads a two-digit field, which the grammar exposes either bare or wrapped */
  static twoDigit(v: hour | minute | second | undefined): string | undefined {
    return v === undefined ? undefined : (typeof v === 'string' ? v : v.B)
  }

  static year(y: year): string {
    switch (y.kind) {
      case K.year_1: return y.B + y.C
      case K.obs_year: return y.B + y.C
      default: { const exhaustive: never = y; throw new Error(exhaustive) }
    }
  }

  /** Returns [before_gmt, hour, minute] for a zone */
  static zone(z: zone): [boolean, number, number] {
    switch (z.kind) {
      case K.zone_1: {
        let offset = z.E
        return [z.B === '-', parseInt(offset.substring(0, 2), 10), parseInt(offset.substring(2, 4), 10)]
      }
      case K.zone_2: {
        // Obsolete zone names (RFC5322 4.3). All the North American ones are
        // behind GMT; anything unrecognised means "unknown local offset".
        let hours = OBS_ZONES[z.F as string]
        if (hours === undefined) return [false, 0, 0]
        return [hours < 0, Math.abs(hours), 0]
      }
    }
  }
}

const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec']

const OBS_ZONES: { [name: string]: number } = {
  'UT': 0, 'GMT': 0,
  'EDT': -4, 'EST': -5,
  'CDT': -5, 'CST': -6,
  'MDT': -6, 'MST': -7,
  'PDT': -7, 'PST': -8,
}
