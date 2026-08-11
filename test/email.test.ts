import { describe, expect, test } from '@jest/globals';
import { readFileSync } from 'fs'
import { Email, DateTime, Mailbox } from '../src';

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
