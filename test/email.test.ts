import { describe, expect, test } from '@jest/globals';
import { readFileSync } from 'fs'
import { Email, DateTime, Mailbox, EmailEncodingError } from '../src';

let email = Email.parse(readFileSync('./test/resources/hello_world.eml', 'ascii'))!
let reply = Email.parse(readFileSync('./test/resources/hello_world_reply.eml', 'ascii'))!

let addresses = (a: ReturnType<typeof email.from>): Mailbox[] =>
  a !== undefined && a.kind === 'list' ? a.value : []

describe('fields', () => {
  test('date', () => {
    expect(email.date()).toEqual(new DateTime(2023, 6, 20, 20, 28, 11, false, 2, 0))
    expect(email.date()?.to_rfc3339()).toEqual('2023-06-20T20:28:11+02:00')
  })
  test('from', () => {
    expect(addresses(email.from())).toEqual([new Mailbox(undefined, 'test@example.com')])
  })
  test('sender', () => {
    expect(addresses(email.sender())).toEqual([new Mailbox('Savannah Secretary', 'savannah@example.com')])
  })
  test('reply_to', () => {
    expect(addresses(email.reply_to())).toEqual([new Mailbox('olivia', 'olivia@example.com')])
  })
  test('to', () => {
    expect(addresses(email.to())).toEqual([
      new Mailbox(undefined, 'bob@example.com'),
      new Mailbox('Alice', 'alice@example.com'),
    ])
  })
  test('cc', () => {
    expect(addresses(email.cc())).toEqual([new Mailbox('carol', 'carol@example.com')])
  })
  test('bcc', () => {
    expect(addresses(email.bcc())).toEqual([new Mailbox('Eve', 'eve@example.com')])
  })
  test('message_id', () => {
    expect(email.message_id()).toEqual("FE97A840-9401-4B26-902E-61EB5D6CD285@example.com")
  })
  test('in_reply_to', () => {
    expect(email.in_reply_to()).toEqual({ kind: 'empty' })
    expect(reply.in_reply_to()).toEqual({ kind: 'text', value: 'FE97A840-9401-4B26-902E-61EB5D6CD285@example.com' })
  })
  test('references', () => {
    expect(email.references()).toEqual({ kind: 'empty' })
    expect(reply.references()).toEqual({ kind: 'text', value: 'FE97A840-9401-4B26-902E-61EB5D6CD285@example.com' })
  })
  test('subject', () => { expect(email.subject()).toBe("This is a test email") })
  test('comments', () => {
    expect(email.header_values('comments').map(v => v.kind === 'text' ? v.value : null))
      .toEqual(["This feature is not used a whole lot", "But it's still good to test it"])
  })
  test('keywords', () => {
    expect(email.header_values('keywords')).toEqual([
      { kind: 'text_list', value: ['tests', 'emails'] },
      { kind: 'text_list', value: ['open source', 'example'] },
    ])
  })
  test('unknown headers keep their original name', () => {
    expect(email.header('X-Universally-Unique-Identifier'))
      .toEqual({ kind: 'text', value: '933A3A26-A86B-4D3C-B393-2C260D5BC557' })
    let names = email.headers().map(h => h.name)
    expect(names).toContain('X-Universally-Unique-Identifier')
    expect(names).toContain('content_type')
  })
})

describe('parse is tolerant', () => {
  test('LF-only messages parse correctly', () => {
    let lf = readFileSync('./test/resources/hello_world.eml', 'ascii').replace(/\r\n/g, '\n')
    let parsed = Email.parse(lf)!
    expect(parsed.subject()).toEqual('This is a test email')
    expect(addresses(parsed.from())).toEqual([new Mailbox(undefined, 'test@example.com')])
  })

  test('accepts bytes as well as strings', () => {
    let bytes = readFileSync('./test/resources/hello_world.eml')
    expect(Email.parse(new Uint8Array(bytes))!.subject()).toEqual('This is a test email')
  })

  describe('string input needs a stated encoding', () => {
    let headers = 'From: a@b.c\r\nSubject: x\r\nContent-Type: text/plain; charset=utf-8\r\n\r\n'
    let text = 'Thís ís válíd ÚTF8 — em dash'

    test('bytes are unambiguous and need no encoding', () => {
      let email = Email.parse(Buffer.from(headers + text, 'utf8'))!
      expect(email.body_text(0)).toEqual(text)
    })

    test("encoding: 'utf-8' encodes the string first", () => {
      let email = Email.parse(headers + text, { encoding: 'utf-8' })!
      expect(email.body_text(0)).toEqual(text)
    })

    test('a character above U+00FF is rejected rather than truncated', () => {
      // The default is latin1, which is byte-preserving; '—' (U+2014) cannot
      // be a single byte, and silently masking it would corrupt the message
      expect(() => Email.parse(headers + text)).toThrow(EmailEncodingError)

      try {
        Email.parse(headers + text)
        throw new Error('expected a throw')
      } catch (error) {
        expect(error).toBeInstanceOf(EmailEncodingError)
        let e = error as EmailEncodingError
        expect(e.charCode).toEqual(0x2014)
        expect(headers.length + text.indexOf('—')).toEqual(e.index)
      }
    })

    test('latin1 round-trips a file read with latin1', () => {
      // This file has 8-bit content, so it exercises the high byte range
      let path = './test/resources/eml/legacy/013.eml'
      let fromString = Email.parse(readFileSync(path, 'latin1'))!
      let fromBytes = Email.parse(new Uint8Array(readFileSync(path)))!
      expect(Array.from(fromString.raw_message)).toEqual(Array.from(fromBytes.raw_message))
      expect(fromString.raw_body_text()).toEqual(fromBytes.raw_body_text())
    })

    test('the encoding of one character no longer changes the whole string', () => {
      // Previously a string was latin1 if every character fit in a byte and
      // UTF-8 otherwise, so adding one character elsewhere flipped how all of
      // it was read. Now the caller says which they meant, and the default is
      // stable regardless of what else the string contains.
      let accented = 'From: a@b.c\r\nSubject: café\r\n\r\nbody\r\n'

      // Headers decode as UTF-8, so a hand-written JS string wants 'utf-8'
      expect(Email.parse(accented, { encoding: 'utf-8' })!.subject()).toEqual('café')

      // Under the byte-preserving default, 'é' is the single byte 0xE9, which
      // is not valid UTF-8 -- the replacement character is the honest result
      expect(Email.parse(accented)!.subject()).toEqual('caf�')
      expect(Email.parse(accented)!.subject())
        .toEqual(Email.parse(accented, { encoding: 'latin1' })!.subject())
    })
  })

  test('returns undefined only when there are no headers at all', () => {
    expect(Email.parse('')).toBeUndefined()
    expect(Email.parse('Subject: x\r\n\r\nbody\r\n')).toBeDefined()
  })
})

describe('parseStrict validates against the RFC5322 grammar', () => {
  let raw = readFileSync('./test/resources/hello_world.eml', 'ascii')

  test('accepts a conforming message and exposes the same fields as parse', () => {
    let strict = Email.parseStrict(raw)!
    expect(strict).toBeDefined()
    expect(strict.subject()).toEqual('This is a test email')
    expect(strict.date()).toEqual(Email.parse(raw)!.date())
  })

  test('rejects LF-only input, which is not valid RFC5322', () => {
    // The grammar requires CRLF. `parse` handles this input fine; `parseStrict`
    // is reporting that it does not conform.
    let lf = raw.replace(/\r\n/g, '\n')
    expect(Email.parseStrict(lf)).toBeUndefined()
    expect(Email.parse(lf)).toBeDefined()
  })

  test('rejects input that is not a message', () => {
    expect(Email.parseStrict('this is not an email at all')).toBeUndefined()
  })

  test('populates prepended, which only the strict grammar produces', () => {
    let withTrace = [
      'Return-Path: <bounce@example.com>\r\n',
      'Received: from a.example.com by b.example.com; Tue, 20 Jun 2023 20:28:11 +0200\r\n',
      'From: test@example.com\r\n',
      'Subject: traced\r\n',
      '\r\n',
      'body\r\n',
    ].join('')

    let strict = Email.parseStrict(withTrace)!
    expect(strict).toBeDefined()
    expect(strict.prepended).toBeDefined()
    expect(strict.prepended!.length).toBeGreaterThan(0)

    let block = strict.prepended![0]
    expect(block.kind).toEqual('TraceFieldBlock')
    if (block.kind === 'TraceFieldBlock') {
      expect(block.trace.return_path).toEqual(new Mailbox(undefined, 'bounce@example.com'))
      expect(block.trace.received.length).toEqual(1)
      expect(block.trace.received[0].date_time)
        .toEqual(new DateTime(2023, 6, 20, 20, 28, 11, false, 2, 0))
    }

    // The fast path does not model trace blocks
    expect(Email.parse(withTrace)!.prepended).toBeUndefined()
  })
})

describe('body', () => {
  test('raw body is available through the MIME structure', () => {
    expect(email.raw_body_text()).toBe('\r\n' +
    '\r\n' +
    '--Apple-Mail=_34F098F6-D5B7-4B8B-8443-7EC0348A5A0E\r\n' +
    'Content-Transfer-Encoding: 7bit\r\n' +
    'Content-Type: text/plain;\r\n' +
    '\tcharset=us-ascii\r\n' +
    '\r\n' +
    'Hello, world\r\n' +
    '\r\n' +
    '-Tester\r\n' +
    '\r\n' +
    '\r\n' +
    '--Apple-Mail=_34F098F6-D5B7-4B8B-8443-7EC0348A5A0E\r\n' +
    'Content-Transfer-Encoding: 7bit\r\n' +
    'Content-Type: text/html;\r\n' +
    '\tcharset=us-ascii\r\n' +
    '\r\n' +
    '<html><head><meta http-equiv="content-type" content="text/html; charset=us-ascii"></head><body style="overflow-wrap: break-word; -webkit-nbsp-mode: space; line-break: after-white-space;"><div dir="auto" style="overflow-wrap: break-word; -webkit-nbsp-mode: space; line-break: after-white-space;">Hello, world<br><br><div>\r\n' +
    '<div>-Spence</div>\r\n' +
    '\r\n' +
    '</div>\r\n' +
    '\r\n' +
    '<br></div></body></html>\r\n' +
    '--Apple-Mail=_34F098F6-D5B7-4B8B-8443-7EC0348A5A0E--')
  })
})
