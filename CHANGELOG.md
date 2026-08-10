Changelog

## Unreleased

- add MIME body parsing (RFC2045-RFC2049) with an API modeled on
  stalwartlabs/mail-parser: multipart trees, base64/quoted-printable
  decoding, charset decoding (RFC2047 encoded words, RFC2231 parameters),
  nested message/rfc822 parts, text/html body and attachment classification
- expose the parsed MIME structure as `email.message` and export
  `MessageParser`, `Message`, `MessagePart` and friends
- test against mail-parser's message corpus (108 messages, LF and CRLF
  forms) with byte-exact agreement on the parsed body structure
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
  value types, so `email.from` and `email.message.from()` produce the same
  objects. `Mailbox` is `{ name?, address? }` (was `{ name?, email }`, with
  `email` required — which could not represent `From: Whomever`), `Group` is
  `{ name?, addresses }` (was `{ display_name, group_list? }`), and `DateTime`
  stores numbers with `to_date()`, `to_rfc3339()`, `to_rfc822()`,
  `to_timestamp()` and `day_of_week()` (was string fields only)
- fix the sign of the obsolete North American timezone names in the strict
  layer: `EST` is now -0500 rather than +0500, matching RFC5322 § 4.3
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