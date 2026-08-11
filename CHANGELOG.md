Changelog

## v1.0.0

First stable release. The library now parses whole messages -- RFC5322 headers
*and* MIME body structure -- with behavior verified against
[stalwartlabs/mail-parser](https://github.com/stalwartlabs/mail-parser): all
107 messages in its corpus match exactly, in both LF and CRLF forms, on the
parsed MIME structure and on every parsed header value, as do its address,
date, Received and Content-Type field test sets.

Everything below is relative to v0.1.3.

### Added

- MIME body parsing (RFC2045-RFC2049): multipart trees, base64 and
  quoted-printable transfer encodings, charset decoding including RFC2047
  encoded words and RFC2231 parameters, nested `message/rfc822` parts, and
  text/html body and attachment classification
- typed header values for every field, including the address, date and
  `Received` parsers, reachable as `from()`, `to()`, `cc()`, `bcc()`,
  `reply_to()`, `sender()`, `date()`, `subject()`, `message_id()`,
  `in_reply_to()`, `references()`, `received()` and `received_all()`
- `Email.parse` and `parseHeaders` accept bytes, a string, or a readable byte
  stream. Given a stream they return a promise, because reading a stream is
  genuinely asynchronous; given bytes or a string they return the `Email`
  directly. There is no separate `parseStream`: a stream is read to completion
  and then parsed, and a distinct name would imply an incremental capability
  that does not exist. `docs/streaming.md` records why, what an incremental
  parser would involve, and what to do when the concern is blocking rather
  than memory
- `Email.parseStrict`, the RFC5322 PEG grammar, now used for what it is good
  at: validating. It checks the grammar consumed the entire input, so LF-only
  input is correctly rejected. It also populates `prepended`, the trace/resent
  field blocks -- though the grammar requires trace fields to be contiguous at
  the start of the header block, which real messages rarely satisfy
- `ParseOptions` on every parse entry point:
  - `maxBytes` rejects oversized messages with `EmailTooLargeError`. For the
    stream variants it is enforced while reading and cancels the stream, so an
    oversized message is never fully buffered just to be rejected
  - `encoding` states how string input becomes bytes, defaulting to `'latin1'`
    (byte-preserving). A character above U+00FF throws `EmailEncodingError`
    instead of being silently truncated. Passing a `Uint8Array` avoids the
    question entirely
- `Email.raw_body()` / `raw_body_text()` for the undecoded body bytes, as a
  view into the bytes the parser already holds
- `test/performance.test.ts`, a baseline suite covering large attachments,
  memory amplification, size limits, text decoding and corpus throughput. Run
  `npm run test:perf` for the memory assertions, which need `--expose-gc`

### Changed

- **BREAKING**: `Email` is the message. `Message`, `MessagePart` and
  `MessageParser` are gone; the parsed structure and header accessors live on
  `Email` itself, and `Email.parse` is the entry point
- **BREAKING**: the typed RFC5322 fields are methods sourced from the parsed
  headers: `email.subject` is `email.subject()`, `email.orig_date` is
  `email.date()`, `email.from` is `email.from()` returning an `Address`
- **BREAKING**: `Email.parse` is the fast tolerant MIME parser and no longer
  runs the PEG grammar, making it roughly 130x faster. Use `parseStrict` to
  validate
- **BREAKING**: remove `Email.body`. It was a second copy of the raw body
  rebuilt from the RFC5322 AST, and frequently wrong: across the corpus it
  resolved for only 43 of 107 messages as stored, because the grammar requires
  CRLF, and its 7-bit `text` rule truncated 8-bit bodies at the first high byte
- **BREAKING**: the value types are shared between both layers. `Mailbox` is
  `{ name?, address? }` (was `{ name?, email }` with `email` required, which
  could not represent `From: Whomever`), `Group` is `{ name?, addresses }`, and
  `DateTime` stores numbers with `to_date()`, `to_rfc3339()`, `to_rfc822()`,
  `to_timestamp()` and `day_of_week()`
- **BREAKING**: `package.json` sets `files`, so the published tarball carries
  `dist` and the changelog only. It was shipping 392 files and 5.7 MB,
  including the entire 331-file test corpus; it is now 34 files and 612 kB.
  Adds `exports` and `engines` (`node >= 18`)

### Fixed

- a memory and throughput problem in the transfer-encoding decoders, which
  accumulated decoded bytes in a `number[]`. Every byte cost a tagged heap
  slot, so a 25 MB base64 attachment produced ~538 MB of transient heap and
  took 5.3 s. Backed by a growable `Uint8Array` it parses in 581 ms with no
  measurable amplification -- one less denial-of-service vector on
  memory-limited runtimes
- slow text decoding on large parts. Single-byte charset decoding and
  `raw_body_text` appended one character at a time; both now build in chunks,
  ~10x and ~15x faster on an 8 MB part. Non-latin1 string input used a
  hand-rolled UTF-8 encoder and now uses the platform `TextEncoder`
- the sign of the obsolete North American timezone names: `EST` is -0500, not
  +0500, per RFC5322 section 4.3
- `received_token` in the grammar now tries `domain` before `word`, so dotted
  hostnames in a Received field parse. Previously `a.example.com` stopped at
  `a` and the whole trace field failed to match
- the package no longer imports Node built-ins. `TextDecoder` was imported
  from `util`, which would have required `nodejs_compat` in a Worker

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