Changelog

## v1.0.0

- add MIME body parsing (RFC2045-RFC2049) with an API modeled on
  stalwartlabs/mail-parser: multipart trees, base64/quoted-printable
  decoding, charset decoding (RFC2047 encoded words, RFC2231 parameters),
  nested message/rfc822 parts, text/html body and attachment classification
- expose the parsed MIME structure as `email.message` and export
  `MessageParser`, `Message`, `MessagePart` and friends
- test against mail-parser's message corpus (108 messages, LF and CRLF
  forms) with byte-exact agreement on the parsed body structure
First stable release. The library now parses whole messages -- headers *and*
MIME body structure -- with behavior verified against stalwartlabs/mail-parser.
Everything below is relative to v0.1.3.

- **BREAKING**: remove `Email.body`. The raw body is now reached through
  `email.message.raw_body()` / `raw_body_text()`, which is a view into the
  bytes the parser already holds instead of a second copy rebuilt from the
  RFC5322 AST. The removed field was also frequently wrong: across the test
  corpus it resolved for only 43 of 107 messages as stored, because the
  grammar requires CRLF line endings, and its 7-bit `text` rule truncated
  8-bit bodies at the first high byte. Dropping the AST walk also makes
  `Email.parse` ~30% faster
- add `Message.raw_body()` / `raw_body_text()` for the undecoded body bytes
- full mail-parser parity for header values: port the address, date and
  Received field parsers, so `HeaderValue` now also carries `address`,
  `datetime` and `received` variants. Adds `message.from()`, `to()`, `cc()`,
  `bcc()`, `reply_to()`, `sender()`, `date()`, `subject()`, `message_id()`,
  `received()` and `received_all()`
- **BREAKING**: the strict RFC5322 layer and the MIME layer now share their
  value types. `Mailbox` is `{ name?, address? }` (was `{ name?, email }`, with
  `email` required — which could not represent `From: Whomever`), `Group` is
  `{ name?, addresses }` (was `{ display_name, group_list? }`), and `DateTime`
  stores numbers with `to_date()`, `to_rfc3339()`, `to_rfc822()`,
  `to_timestamp()` and `day_of_week()` (was string fields only)
- fix the sign of the obsolete North American timezone names in the strict
  layer: `EST` is now -0500 rather than +0500, matching RFC5322 § 4.3
- **BREAKING**: `Email` is now the message. `Message`/`MessagePart` are gone;
  the parsed structure and the header accessors live on `Email` itself, so
  `email.message.from()` is now `email.from()` and there is no wrapper object
- **BREAKING**: `MessageParser` is removed. Use the `Email` statics:
  - `Email.parse(bytes | string)` — the fast, tolerant MIME parser. This is
    now the default path, so parsing no longer runs the PEG grammar
  - `Email.parseHeaders(...)` — headers only
  - `Email.parseStream(stream)` / `parseStreamHeaders(...)` — read a byte
    stream to completion, then parse (for Cloudflare Workers' `message.raw`)
  - `Email.parseStrict(string)` — additionally validates against the full
    RFC5322 grammar, returning undefined when the message does not conform.
    ~130x slower; requires CRLF. This is where `prepended` comes from
- **BREAKING**: the typed RFC5322 fields are now methods sourced from the
  parsed headers: `email.subject` is `email.subject()`, `email.orig_date` is
  `email.date()`, `email.from` is `email.from()` returning an `Address`
- fix `received_token` in the grammar to try `domain` before `word`, so
  dotted hostnames in a Received field parse. Previously `a.example.com`
  stopped at `a` and the whole trace field failed to match
- fix a memory and throughput problem in the transfer-encoding decoders,
  which accumulated decoded bytes in a `number[]` before converting to a
  `Uint8Array`. Every byte cost a tagged heap slot, so a 25 MB base64
  attachment produced ~538 MB of transient heap and took 5.3 s. Backed by a
  growable `Uint8Array` the same message parses in 581 ms with no measurable
  amplification -- a 9x speedup, and one less denial-of-service vector on
  memory-limited runtimes
- add a `ParseOptions` argument to every parse entry point:
  - `maxBytes` rejects oversized messages with `EmailTooLargeError`. For the
    stream variants it is enforced while reading and cancels the stream, so an
    oversized message is never fully buffered just to be rejected
  - `encoding` states how string input becomes bytes. Previously this was
    inferred -- all characters <= 0xFF meant latin1, otherwise UTF-8 -- so one
    character could flip how the entire string was read. It now defaults to
    `'latin1'` (byte-preserving) and a character above U+00FF throws
    `EmailEncodingError` instead of being silently truncated. Passing a
    `Uint8Array` avoids the question entirely
- **BREAKING**: `package.json` now sets `files`, so the published tarball
  carries `dist` and the changelog only. It was shipping 392 files and 5.7 MB,
  including the entire 331-file test corpus; it is now 34 files and 612 kB.
  Adds `exports` and `engines` (`node >= 18`)
- speed up text decoding on large parts. Single-byte charset decoding and
  `raw_body_text` appended one character at a time; both now build in chunks,
  which is ~10x and ~15x faster respectively on an 8 MB part. String input
  containing non-latin1 characters was encoded by a hand-rolled UTF-8 encoder
  accumulating a `number[]`; it now uses the platform `TextEncoder`, ~20x
  faster with no transient heap growth
- stop importing `TextDecoder` from `util`, so the package does not require
  Node built-ins at runtime -- both `TextDecoder` and `TextEncoder` are
  globals in Node and in Workers
- add `test/performance.test.ts`, a performance baseline suite covering large
  attachments, memory amplification, size limits, text decoding and corpus
  throughput. Run `npm run test:perf` to include the memory assertions, which
  need `--expose-gc`
- document why the parser cannot consume a byte stream incrementally, and
  what a real streaming implementation would take, in `docs/streaming.md`

## v0.1.3 (2023-11-18)

- Fix module packaging bug and make example from README slightly more clear

## v0.1.2 (2023-06-29)

- polish wording in README and fix some typos
- remove references in README to underlying parser

## v0.1.1 (2023-06-22)

- fix typos in README

## v0.1.0 (2023-06-22)

- first release
- basic functionality involving parsing an email as a string and then exposing types