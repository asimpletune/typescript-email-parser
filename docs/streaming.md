# Streaming: what is supported, and what is not

`Email.parse` accepts a readable byte stream:

```typescript
export default {
  async email(message, env, ctx) {
    let email = await Email.parse(message.raw, { maxBytes: 25 * 1024 * 1024 })
    console.log(email?.body_text(0))
  }
}
```

**This reads the stream to completion and then parses it.** It is not
incremental. `parse` is deliberately the same method used for bytes and
strings, rather than a separate `parseStream`, because a separate name would
imply a streaming capability that does not exist. The only thing a stream
changes is that the call becomes asynchronous, since reading a stream really
is asynchronous:

```typescript
Email.parse(bytes)          // Email | undefined
Email.parse(string)         // Email | undefined
await Email.parse(stream)   // Email | undefined  -- reads, then parses
```

The `maxBytes` limit is worth setting on the stream path in particular: it is
enforced **while reading** and cancels the stream as soon as it is exceeded,
so an oversized message is never fully buffered just to be rejected.

Message size is bounded in practice — Gmail caps attachments at 25 MB, and
[Cloudflare Email Routing](https://developers.cloudflare.com/email-routing/)
rejects oversized mail at the SMTP stage — so buffering is a real constraint
rather than an unbounded one.

## Why it is not incremental

The parser is random-access by design. Four properties depend on holding the
whole message, and each is load-bearing rather than incidental:

1. **Backtracking.** `MessageStream.checkpoint()` / `restore()` rewind the
   cursor. `decodeBase64Mime` and `decodeQuotedPrintableMime`
   (`src/mime/decoders.ts`) rewind over the *entire part* and return
   `INVALID_OFFSET` when they hit undecodable data, so the caller can re-read
   those same bytes as plain text. That recovery is what makes the malformed
   corpus pass.

2. **Views, not copies.** `mimePart()` returns `stream.bytes(start, end)` — a
   subarray view into the full buffer. Binary parts therefore cost nothing to
   extract. In a streaming parser every part body would need copying into its
   own buffer.

3. **Absolute offsets.** Every `EmailPart` records `offset_header`,
   `offset_body` and `offset_end` into `raw_message`, and `Email.header_raw()`
   and `raw_body()` slice it on demand. These are part of the public API and
   match mail-parser's. Streaming means either dropping them or redefining
   them as relative-to-part.

4. **Backwards reads during recovery.** The recovery paths at the end of
   `parseImpl` re-read `rawMessage.subarray(part.offset_body, ...)` — bytes
   *behind* the cursor — to rebuild an interrupted nested message. A streaming
   parser has already discarded those.

This matches the upstream design. [stalwartlabs/mail-parser](https://github.com/stalwartlabs/mail-parser)
takes `&[u8]` and returns a `Message<'x>` that borrows from it; its README
states the goal plainly — *"Zero-copy: practically all strings returned by
this library are `Cow<str>` references to the input raw message"* — which
forecloses incremental parsing by construction. There is no `Read` impl, no
`async fn`, and no `Stream` impl anywhere in it.
[Issue #76, "How to stream MIME into mail-parser?"](https://github.com/stalwartlabs/mail-parser/issues/76),
asked for exactly that and was closed. Their `mailbox` module streams *mbox
and maildir files* to find message boundaries, but then buffers each whole
message (`contents: Vec<u8>`) and hands it to the same non-streaming parser.

## What a real implementation would involve

Roughly, a second parser rather than a modification of this one:

- **A push/pull API** distinct from `parse()`, e.g. emitting `onPartStart`,
  `onBodyChunk`, `onPartEnd`, or an async iterator of parts. The existing
  `Email`/`EmailPart` tree stays as the buffered representation.
- **Boundary matching across chunk edges.** Retain a tail buffer of
  `boundary.length + 4` bytes between chunks so `--boundary` spanning a chunk
  edge is still found. `seekNextPart` currently scans arbitrarily far and
  rewinds when the boundary is absent — that rewind has to become "buffer
  until found or EOF".
- **Streaming transfer decoding.** Base64 and quoted-printable are already
  incremental state machines; they mainly need their rewind-on-failure paths
  replaced with a forward-only error signal, which changes recovery behavior
  on malformed input and would need its own corpus expectations.
- **Streaming charset decoding.** `TextDecoder` supports `{ stream: true }`
  for multi-byte charsets split across chunks. The single-byte tables in
  `src/mime/charset.tables.ts` are stateless and need no change.
- **An offset policy.** Either drop the offset fields from the streaming
  representation, or track them as running counters and accept that
  `header_raw()` / `raw_body()` are unavailable without the original bytes.
- **Test strategy.** Feed every message in `test/resources/eml` through chunk
  sizes 1, 7, 512 and 4096 and assert the streamed result matches the buffered
  parse. Chunk-size independence is the property that matters, and the corpus
  already provides the inputs. `test/mime.test.ts` does exactly this for the
  buffered stream path today.

The realistic outcome is that a streaming parser converges on the buffered
result for well-formed mail but diverges on the malformed corpus, because most
of the recovery logic is defined in terms of re-reading. That divergence, not
the boundary scanning, is the hard design question to settle first.

## If the concern is blocking, not memory

Parsing is CPU-bound and synchronous. A 25 MB attachment takes ~580 ms, and in
Node that blocks the event loop for the duration — every other request on the
process waits. Incremental parsing would *not* fix this on its own: the same
total work still happens on the same thread.

The effective options are:

- **Parse off the main thread** (`worker_threads`, or a queue). No library
  change needed, and it fixes throughput as well as latency. This is the right
  answer for a Node server handling large mail.
- **Parse only what you need.** `Email.parseHeaders` stops at the blank line
  ending the header block: 0.2 ms versus 581 ms on a 25 MB message. If you are
  routing or filtering on headers, never decode the body.
- **Cap the input.** `maxBytes` turns an unbounded stall into a rejection.

Cloudflare Workers has no `worker_threads`, and its CPU limits apply
regardless, so there `parseHeaders` and `maxBytes` are the tools available.
