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