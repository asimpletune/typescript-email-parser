import { describe, expect, test } from '@jest/globals'
import { readFileSync, readdirSync } from 'fs'
import { join } from 'path'
import { Email, EmailPart, PartType, HeaderValue, Host, Mailbox, DateTime, htmlToText, textToHtml, base64Decode, quotedPrintableDecode } from '../src'
import { parseAddress } from '../src/mime/address'
import { parseDate } from '../src/mime/date'
import { decodeRfc2047 } from '../src/mime/decoders'
import { parseContentType } from '../src/mime/headers'
import { parseReceived } from '../src/mime/received'
import { MessageStream } from '../src/mime/stream'

/*
 * The message corpus under test/resources/eml and the expected outputs come
 * from stalwartlabs/mail-parser; the parser is expected to produce the same
 * MIME structure (bodies, attachments, offsets) as mail-parser does.
 */

let stripCrlf = (bytes: Buffer): Uint8Array => {
  let result: number[] = []
  for (let i = 0; i < bytes.length; i++) {
    if (bytes[i] !== 0x0d) result.push(bytes[i])
  }
  return Uint8Array.from(result)
}

let addCrlf = (bytes: Buffer): Uint8Array => {
  let result: number[] = []
  let last = 0
  for (let i = 0; i < bytes.length; i++) {
    if (bytes[i] === 0x0a && last !== 0x0d) result.push(0x0d)
    result.push(bytes[i])
    last = bytes[i]
  }
  return Uint8Array.from(result)
}

let projectHost = (h: Host): any => h.kind === 'name' ? { Name: h.value } : { IpAddr: h.value }

// Projects a parsed header value onto mail-parser's serialized shape
let projectValue = (v: HeaderValue): any => {
  switch (v.kind) {
    case 'text': return { Text: v.value }
    case 'text_list': return { TextList: v.value }
    case 'content_type': return {
      ContentType: {
        c_type: v.value.c_type,
        c_subtype: v.value.c_subtype !== undefined ? v.value.c_subtype : null,
        attributes: v.value.attributes !== undefined
          ? v.value.attributes.map(a => ({ name: a.name, value: a.value }))
          : null,
      },
    }
    case 'datetime': return { DateTime: { ...v.value } }
    case 'address': return {
      Address: v.value.kind === 'list'
        ? { List: v.value.value.map(projectMailbox) }
        : { Group: v.value.value.map(g => ({ name: g.name ?? null, addresses: g.addresses.map(projectMailbox) })) },
    }
    case 'received': {
      let r: any = {}
      for (let k of RECEIVED_FIELDS) {
        let value = (v.value as any)[k]
        if (value === undefined) continue
        r[k] = (k === 'from' || k === 'by' || k === 'helo') ? projectHost(value)
          : k === 'date' ? { ...value }
            : value
      }
      return { Received: r }
    }
    default: return 'Empty'
  }
}

let RECEIVED_FIELDS = [
  'from', 'from_ip', 'from_iprev', 'by', 'for_', 'with', 'tls_version',
  'tls_cipher', 'id', 'ident', 'helo', 'helo_cmd', 'via', 'date',
]

let projectMailbox = (m: Mailbox): any => ({
  name: m.name !== undefined ? m.name : null,
  address: m.address !== undefined ? m.address : null,
})

let projectHeaders = (part: EmailPart): any =>
  part.headers.map(h => ({ name: h.name, value: projectValue(h.value) }))

// mail-parser serializes unknown header names as {other: "..."} and writes an
// explicit null for every absent Received field; normalize both away.
let expectedHeaders = (part: any): any =>
  (part.headers || []).map((h: any) => ({
    name: h.name !== null && typeof h.name === 'object' && 'other' in h.name ? h.name.other : h.name,
    value: h.value !== null && typeof h.value === 'object' && h.value.Received !== undefined
      ? {
          Received: Object.keys(h.value.Received)
            .filter(k => h.value.Received[k] !== null)
            .reduce((acc: any, k) => { acc[k] = h.value.Received[k]; return acc }, {}),
        }
      : h.value,
  }))

// Projects a parsed Message onto mail-parser's serialized shape
let projectBody = (body: PartType): any => {
  switch (body.kind) {
    case 'text': return { Text: body.value }
    case 'html': return { Html: body.value }
    case 'binary': return { Binary: Array.from(body.value) }
    case 'inline_binary': return { InlineBinary: Array.from(body.value) }
    case 'message': return { Message: projectMessage(body.value) }
    case 'multipart': return { Multipart: body.value }
  }
}

let projectPart = (part: EmailPart): any => ({
  headers: projectHeaders(part),
  is_encoding_problem: part.is_encoding_problem,
  body: projectBody(part.body),
  offset_header: part.offset_header,
  offset_body: part.offset_body,
  offset_end: part.offset_end,
})

let projectMessage = (message: Email): any => ({
  html_body: message.html_body,
  text_body: message.text_body,
  attachments: message.attachments,
  parts: message.parts.map(projectPart),
})

// Projects mail-parser's expected JSON onto the same shape (drops headers)
let projectExpected = (message: any): any => ({
  html_body: message.html_body,
  text_body: message.text_body,
  attachments: message.attachments,
  parts: (message.parts || []).map((part: any) => ({
    headers: expectedHeaders(part),
    is_encoding_problem: part.is_encoding_problem,
    body: part.body !== null && typeof part.body === 'object' && part.body.Message !== undefined
      ? { Message: projectExpected(part.body.Message) }
      : part.body,
    offset_header: part.offset_header,
    offset_body: part.offset_body,
    offset_end: part.offset_end,
  })),
})

describe('message corpus (stalwartlabs/mail-parser)', () => {
  for (let suite of ['rfc', 'legacy', 'malformed', 'thirdparty']) {
    describe(suite, () => {
      let dir = join(__dirname, 'resources', 'eml', suite)
      let files = readdirSync(dir).filter(f => f.endsWith('.eml')).sort()
      expect(files.length).toBeGreaterThan(0)

      for (let file of files) {
        let raw = readFileSync(join(dir, file))
        let base = file.substring(0, file.length - 4)

        test(`${base} (lf)`, () => {
          let expected = JSON.parse(readFileSync(join(dir, `${base}.json`), 'utf8'))
          let message = Email.parse(stripCrlf(raw))
          expect(message).toBeDefined()
          expect(projectMessage(message as Email)).toEqual(projectExpected(expected))
        })

        test(`${base} (crlf)`, () => {
          let expected = JSON.parse(readFileSync(join(dir, `${base}.crlf.json`), 'utf8'))
          let message = Email.parse(addCrlf(raw))
          expect(message).toBeDefined()
          expect(projectMessage(message as Email)).toEqual(projectExpected(expected))
        })
      }
    })
  }
})

describe('content-type parsing (stalwartlabs/mail-parser test set)', () => {
  let tests = JSON.parse(readFileSync(join(__dirname, 'resources', 'content_type.json'), 'utf8'))

  test('parses all content-type headers', () => {
    for (let entry of tests) {
      let value = parseContentType(new MessageStream(Uint8Array.from(Buffer.from(entry.header, 'utf8'))))
      // The test set stores attributes as [name, value] pairs
      let actual = value.kind === 'content_type'
        ? {
            c_type: value.value.c_type,
            c_subtype: value.value.c_subtype !== undefined ? value.value.c_subtype : null,
            attributes: value.value.attributes !== undefined
              ? value.value.attributes.map(a => [a.name, a.value])
              : null,
          }
        : null
      // Some entries omit null fields instead of spelling them out
      let expected = entry.expected !== null && entry.expected !== undefined
        ? {
            c_type: entry.expected.c_type,
            c_subtype: entry.expected.c_subtype !== undefined ? entry.expected.c_subtype : null,
            attributes: entry.expected.attributes !== undefined ? entry.expected.attributes : null,
          }
        : null
      expect(actual).toEqual(expected)
    }
  })
})

describe('address parsing (stalwartlabs/mail-parser test set)', () => {
  let tests = JSON.parse(readFileSync(join(__dirname, 'resources', 'address.json'), 'utf8'))

  test('parses all address headers', () => {
    expect(tests.length).toBeGreaterThan(0)
    for (let entry of tests) {
      let value = parseAddress(new MessageStream(Uint8Array.from(Buffer.from(entry.header, 'utf8'))))
      let actual = value.kind === 'address'
        ? (value.value.kind === 'list'
            ? { List: value.value.value.map(projectMailbox) }
            : { Group: value.value.value.map(g => ({ name: g.name ?? null, addresses: g.addresses.map(projectMailbox) })) })
        : null
      expect(actual).toEqual(entry.expected === undefined ? null : entry.expected)
    }
  })
})

describe('date parsing (stalwartlabs/mail-parser test set)', () => {
  let tests = JSON.parse(readFileSync(join(__dirname, 'resources', 'date.json'), 'utf8'))

  test('parses all date headers', () => {
    expect(tests.length).toBeGreaterThan(0)
    for (let entry of tests) {
      let value = parseDate(new MessageStream(Uint8Array.from(Buffer.from(entry.header, 'utf8'))))
      let actual = value.kind === 'datetime' ? { ...value.value } : null
      expect(actual).toEqual(entry.expected === undefined ? null : entry.expected)
    }
  })

  test('converts to timestamps, Date and RFC3339/RFC822', () => {
    let dt = new DateTime(2003, 7, 1, 10, 52, 37, false, 2, 0)
    expect(dt.to_timestamp()).toEqual(new Date('2003-07-01T10:52:37+02:00').getTime() / 1000)
    expect(dt.to_rfc3339()).toEqual('2003-07-01T10:52:37+02:00')
    expect(dt.to_rfc822()).toEqual('Tue, 1 Jul 2003 10:52:37 +0200')
    expect(dt.to_date().toISOString()).toEqual('2003-07-01T08:52:37.000Z')
    expect(dt.day_of_week()).toEqual(2)

    let west = new DateTime(1997, 11, 21, 10, 1, 10, true, 6, 0)
    expect(west.to_timestamp()).toEqual(new Date('1997-11-21T10:01:10-06:00').getTime() / 1000)

    // Round-trips through the epoch
    expect(DateTime.from_timestamp(dt.to_timestamp()).to_timestamp()).toEqual(dt.to_timestamp())
    expect(DateTime.from_timestamp(0).to_rfc3339()).toEqual('1970-01-01T00:00:00Z')
    expect(DateTime.parse_rfc3339('2004-06-28T23:43:45.000Z')?.to_rfc3339())
      .toEqual('2004-06-28T23:43:45Z')
  })
})

describe('received parsing (stalwartlabs/mail-parser test set)', () => {
  let tests = JSON.parse(readFileSync(join(__dirname, 'resources', 'received.json'), 'utf8'))

  test('parses all Received headers', () => {
    expect(tests.length).toBeGreaterThan(0)
    for (let entry of tests) {
      let value = parseReceived(new MessageStream(Uint8Array.from(Buffer.from(entry.header, 'utf8'))))
      let actual = value.kind === 'received' ? projectValue(value).Received : null
      // The fixtures spell out absent fields as null
      let expected = entry.expected === undefined || entry.expected === null
        ? null
        : Object.keys(entry.expected)
            .filter(k => entry.expected[k] !== null)
            .reduce((acc: any, k) => { acc[k] = entry.expected[k]; return acc }, {})
      expect(actual).toEqual(expected)
    }
  })
})

describe('typed header accessors', () => {
  let message = Email.parse(readFileSync('./test/resources/hello_world.eml', 'latin1'))!

  test('from/to/cc return shared Mailbox objects', () => {
    let from = message.from()
    expect(from?.kind).toEqual('list')
    expect(from?.kind === 'list' && from.value[0]).toEqual(new Mailbox(undefined, 'test@example.com'))
    expect(message.to()?.kind).toEqual('list')
  })

  test('date returns a shared DateTime', () => {
    let date = message.date()
    expect(date).toBeInstanceOf(DateTime)
    expect(date?.year).toEqual(2023)
    expect(date?.month).toEqual(6)
    expect(date?.day).toEqual(20)
    expect(date?.to_rfc3339()).toEqual('2023-06-20T20:28:11+02:00')
  })

  test('subject and message_id', () => {
    expect(message.subject()).toEqual('This is a test email')
    expect(message.message_id()).toEqual('FE97A840-9401-4B26-902E-61EB5D6CD285@example.com')
  })
})

describe('rfc 2047 encoded words', () => {
  let cases: [string, string][] = [
    ['?iso-8859-1?q?this=20is=20some=20text?=', 'this is some text'],
    ['?iso-8859-1?q?this is some text?=', 'this is some text'],
    ['?US-ASCII?Q?Keith_Moore?=', 'Keith Moore'],
    ['?iso_8859-1:1987?Q?Keld_J=F8rn_Simonsen?=', 'Keld Jørn Simonsen'],
    ['?ISO-8859-1?B?SWYgeW91IGNhbiByZWFkIHRoaXMgeW8=?=', 'If you can read this yo'],
    ['?ISO-8859-2?B?dSB1bmRlcnN0YW5kIHRoZSBleGFtcGxlLg==?=', 'u understand the example.'],
    ['?ISO-8859-1?Q?Olle_J=E4rnefors?=', 'Olle Järnefors'],
    ['?iso-8859-1?Q?=805.4bn?=', '€5.4bn'],
    ['?ISO-8859-1?Q?Patrik_F=E4ltstr=F6m?=', 'Patrik Fältström'],
    ['?ISO-8859-1*?Q?a?=', 'a'],
    ['?ISO-8859-1**?Q?a_b?=', 'a b'],
    ['?utf-8?b?VGjDrXMgw61zIHbDoWzDrWQgw5pURjg=?=', 'Thís ís válíd ÚTF8'],
    ['?utf-8*unknown?q?Th=C3=ADs_=C3=ADs_v=C3=A1l=C3=ADd_=C3=9ATF8?=', 'Thís ís válíd ÚTF8'],
    ['?Iso-8859-6?Q?=E5=D1=CD=C8=C7 =C8=C7=E4=D9=C7=E4=E5?=', 'مرحبا بالعالم'],
    ['?Iso-8859-6*arabic?b?5dHNyMcgyMfk2cfk5Q==?=', 'مرحبا بالعالم'],
    ['?shift_jis?B?g26DjYFbgUWDj4Fbg4uDaA==?=', 'ハロー・ワールド'],
  ]

  test('decodes encoded words', () => {
    for (let [input, expected] of cases) {
      let stream = new MessageStream(Uint8Array.from(Buffer.from(input, 'binary')))
      expect(decodeRfc2047(stream)).toEqual(expected)
    }
  })
})

describe('transfer encoding decoders', () => {
  test('base64', () => {
    expect(base64Decode(Uint8Array.from(Buffer.from('SGVsbG8gd29ybGQ=')))).toEqual(
      Uint8Array.from(Buffer.from('Hello world'))
    )
    expect(base64Decode(Uint8Array.from(Buffer.from('SGVsbG8g\r\nd29ybGQ=')))).toEqual(
      Uint8Array.from(Buffer.from('Hello world'))
    )
    expect(base64Decode(Uint8Array.from(Buffer.from('SGVsbG8*')))).toBeUndefined()
  })

  test('quoted-printable', () => {
    expect(quotedPrintableDecode(Uint8Array.from(Buffer.from('this=20is=20some=20text')))).toEqual(
      Uint8Array.from(Buffer.from('this is some text'))
    )
    expect(quotedPrintableDecode(Uint8Array.from(Buffer.from('hard line break\r\nsoft line=\r\n break')))).toEqual(
      Uint8Array.from(Buffer.from('hard line break\r\nsoft line break'))
    )
  })
})

describe('html conversion', () => {
  test('html to text', () => {
    expect(htmlToText('<html><body><p>Hello<br>world</p></body></html>')).toEqual('Hello\nworld\n')
    expect(htmlToText('<b>Hello</b> <i>world</i>!')).toEqual('Hello world!')
    expect(htmlToText('Hello&nbsp;&lt;world&gt;')).toEqual('Hello <world>')
    expect(htmlToText('<head><title>skip</title></head>text')).toEqual('text')
    expect(htmlToText('a<!-- comment -->b')).toEqual('ab')
  })

  test('text to html', () => {
    expect(textToHtml('Hello,\nworld\r\n<again>')).toEqual(
      '<html><body>Hello,<br/>world<br/>&lt;again></body></html>'
    )
  })
})

describe('raw body', () => {
  let read = (p: string) => readFileSync(p, 'latin1')

  test('matches the bytes between the headers and the end of the message', () => {
    let raw = read('./test/resources/hello_world.eml')
    let message = Email.parse(raw)!
    let root = message.parts[0]
    let expected = Buffer.from(
      message.raw_message.subarray(root.offset_body, root.offset_end)
    ).toString('latin1')

    expect(message.raw_body_text()).toEqual(expected)
    expect(message.raw_body()).toEqual(message.raw_message.subarray(root.offset_body, root.offset_end))
  })

  test('is undefined for a message with no body', () => {
    let message = Email.parse('Subject: no body here\r\n')!
    expect(message.raw_body()).toBeUndefined()
    expect(message.raw_body_text()).toBeUndefined()
  })

  test('resolves for LF-only input, which the RFC5322 grammar rejects', () => {
    // The strict grammar requires CRLF and yields no fields here; the MIME
    // layer is line-ending tolerant, so the body is still recovered.
    let lfOnly = read('./test/resources/eml/rfc/000.eml').replace(/\r\n/g, '\n')
    expect(lfOnly).not.toContain('\r')

    let body = Email.parse(lfOnly)!.raw_body_text()
    expect(body).toBeDefined()
    expect(body).toContain('This is the preamble area of a multipart message')
  })

  test('is not truncated by 8-bit content', () => {
    // The grammar's `text` rule is 7-bit and stops at the first high byte.
    let raw = read('./test/resources/eml/legacy/013.eml').replace(/\r?\n/g, '\r\n')
    let body = Email.parse(raw)!.raw_body_text()!
    expect(body.length).toBeGreaterThan(700)
    expect(body).toContain('Frösche')
  })
})

describe('Email is the message', () => {
  let email = Email.parse(readFileSync('./test/resources/hello_world.eml', 'ascii'))!

  test('exposes the parsed MIME structure directly', () => {
    // multipart/alternative with a text and an HTML part
    expect(email.parts.length).toEqual(3)
    expect(email.text_body).toEqual([1])
    expect(email.html_body).toEqual([2])
    expect(email.attachments).toEqual([])
    expect(email.body_text(0)).toContain('Hello, world')
    expect(email.body_html(0)).toContain('<html>')
    expect(email.root_part().content_type()?.ctype()).toEqual('multipart')
    expect(email.root_part().content_type()?.subtype()).toEqual('alternative')
  })

  test('there is no separate message wrapper', () => {
    expect(email.raw_body_text()).toContain('--Apple-Mail=_34F098F6-D5B7-4B8B-8443-7EC0348A5A0E')
    expect('message' in email).toBe(false)
    expect('body' in email).toBe(false)
  })
})

describe('stream input', () => {
  let raw = readFileSync('./test/resources/hello_world.eml')

  let streamOf = (bytes: Buffer, chunkSize: number): ReadableStream<Uint8Array> => {
    let offset = 0
    return new ReadableStream<Uint8Array>({
      pull(controller) {
        if (offset >= bytes.length) {
          controller.close()
          return
        }
        controller.enqueue(new Uint8Array(bytes.subarray(offset, offset + chunkSize)))
        offset += chunkSize
      },
    })
  }

  test('parse of a stream matches parse of bytes, regardless of chunk size', async () => {
    let direct = Email.parse(new Uint8Array(raw))!

    for (let chunkSize of [1, 7, 512, 4096, raw.length * 2]) {
      let streamed = await Email.parse(streamOf(raw, chunkSize))
      expect(streamed).toBeDefined()
      expect(projectMessage(streamed as Email)).toEqual(projectMessage(direct))
      expect(streamed!.raw_message).toEqual(direct.raw_message)
    }
  })

  test('parseHeaders of a stream reads only the headers', async () => {
    let email = await Email.parseHeaders(streamOf(raw, 64))
    expect(email).toBeDefined()
    expect(email!.parts.length).toEqual(1)
    expect(email!.subject()).toEqual('This is a test email')
  })
})
