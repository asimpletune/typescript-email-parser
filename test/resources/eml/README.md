# Test message corpus

The `.eml` messages and expected `.json` / `.crlf.json` outputs in `rfc/`,
`legacy/`, `malformed/` and `thirdparty/` are taken from
[stalwartlabs/mail-parser](https://github.com/stalwartlabs/mail-parser)
(`resources/eml`), © 2020 Stalwart Labs LLC, licensed under Apache-2.0 OR MIT.
The same applies to `../content_type.json`.

Each message is tested in two forms, exactly as mail-parser does:

- `NNN.json` — expected output after removing all `\r` characters (LF form)
- `NNN.crlf.json` — expected output after normalizing line endings to `\r\n`

These files are byte-exact fixtures; `.gitattributes` disables line-ending
conversion for this directory.
