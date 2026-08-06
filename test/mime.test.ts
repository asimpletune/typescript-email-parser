import { describe, expect, test } from '@jest/globals'
import { readFileSync, readdirSync } from 'fs'
import { join } from 'path'
import { Email } from '../src/email'
import { MessageParser, Message, MessagePart, PartType, htmlToText, textToHtml, base64Decode, quotedPrintableDecode } from '../src/mime'
import { decodeRfc2047 } from '../src/mime/decoders'
import { parseContentType } from '../src/mime/headers'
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

// Projects a parsed Message onto mail-parser's serialized shape (body
// structure only; headers are compared through their own tests)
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

let projectPart = (part: MessagePart): any => ({
  is_encoding_problem: part.is_encoding_problem,
  body: projectBody(part.body),
  offset_header: part.offset_header,
  offset_body: part.offset_body,
  offset_end: part.offset_end,
})

let projectMessage = (message: Message): any => ({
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
          let message = new MessageParser().parse(stripCrlf(raw))
          expect(message).toBeDefined()
          expect(projectMessage(message as Message)).toEqual(projectExpected(expected))
        })

        test(`${base} (crlf)`, () => {
          let expected = JSON.parse(readFileSync(join(dir, `${base}.crlf.json`), 'utf8'))
          let message = new MessageParser().parse(addCrlf(raw))
          expect(message).toBeDefined()
          expect(projectMessage(message as Message)).toEqual(projectExpected(expected))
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
    let message = new MessageParser().parse(raw)!
    let root = message.parts[0]
    let expected = Buffer.from(
      message.raw_message.subarray(root.offset_body, root.offset_end)
    ).toString('latin1')

    expect(message.raw_body_text()).toEqual(expected)
    expect(message.raw_body()).toEqual(message.raw_message.subarray(root.offset_body, root.offset_end))
  })

  test('is undefined for a message with no body', () => {
    let message = new MessageParser().parse('Subject: no body here\r\n')!
    expect(message.raw_body()).toBeUndefined()
    expect(message.raw_body_text()).toBeUndefined()
  })

  test('Email.body is derived from the MIME structure', () => {
    let raw = read('./test/resources/hello_world.eml')
    let email = Email.parse(raw)!
    expect(email.body).toEqual(email.message!.raw_body_text())
    // enumerable, so it still survives serialization and Object.keys
    expect(Object.keys(email)).toContain('body')
    expect(JSON.parse(JSON.stringify(email)).body).toEqual(email.body)
  })

  test('Email.body survives LF-only input, which the RFC5322 grammar rejects', () => {
    // The grammar requires CRLF, so the strict layer yields no fields here;
    // the body still comes back correctly because it is derived from the
    // MIME layer, which is line-ending tolerant.
    let lfOnly = read('./test/resources/eml/rfc/000.eml').replace(/\r\n/g, '\n')
    expect(lfOnly).not.toContain('\r')

    let email = Email.parse(lfOnly)!
    expect(email.body).toBeDefined()
    expect(email.body).toContain('This is the preamble area of a multipart message')
  })

  test('Email.body is not truncated by 8-bit content', () => {
    // The grammar's `text` rule is 7-bit, so the old AST-derived body stopped
    // at the first high byte.
    let raw = read('./test/resources/eml/legacy/013.eml').replace(/\r?\n/g, '\r\n')
    let email = Email.parse(raw)!
    expect(email.body!.length).toBeGreaterThan(700)
    expect(email.body).toContain('Frösche')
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

  test('parse_stream matches parse regardless of chunk size', async () => {
    let direct = new MessageParser().parse(new Uint8Array(raw))!

    for (let chunkSize of [1, 7, 512, 4096, raw.length * 2]) {
      let streamed = await new MessageParser().parse_stream(streamOf(raw, chunkSize))
      expect(streamed).toBeDefined()
      expect(projectMessage(streamed as Message)).toEqual(projectMessage(direct))
      expect(streamed!.raw_message).toEqual(direct.raw_message)
    }
  })

  test('parse_stream_headers reads only the headers', async () => {
    let message = await new MessageParser().parse_stream_headers(streamOf(raw, 64))
    expect(message).toBeDefined()
    expect(message!.parts.length).toEqual(1)
    expect(message!.header('subject')).toEqual({ kind: 'text', value: 'This is a test email' })
  })

  test('accepts Buffer, ArrayBuffer and views', () => {
    let expected = projectMessage(new MessageParser().parse(new Uint8Array(raw))!)
    let arrayBuffer = raw.buffer.slice(raw.byteOffset, raw.byteOffset + raw.byteLength)

    for (let input of [raw, arrayBuffer, new Uint8Array(arrayBuffer)]) {
      expect(projectMessage(new MessageParser().parse(input)!)).toEqual(expected)
    }
  })
})

describe('Email integration', () => {
  let email = Email.parse(readFileSync('./test/resources/hello_world.eml', 'ascii'))!

  test('exposes the parsed MIME structure', () => {
    let message = email.message!
    expect(message).toBeDefined()
    // multipart/alternative with a text and an HTML part
    expect(message.parts.length).toEqual(3)
    expect(message.text_body).toEqual([1])
    expect(message.html_body).toEqual([2])
    expect(message.attachments).toEqual([])
    expect(message.body_text(0)).toContain('Hello, world')
    expect(message.body_html(0)).toContain('<html>')
    expect(message.root_part().content_type()?.ctype()).toEqual('multipart')
    expect(message.root_part().content_type()?.subtype()).toEqual('alternative')
  })

  test('raw body is still available', () => {
    expect(email.body).toContain('--Apple-Mail=_34F098F6-D5B7-4B8B-8443-7EC0348A5A0E')
  })
})
