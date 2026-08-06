# Streaming: findings and what a real implementation would take

**Status: tabled.** No streaming API is implemented. This document records what
was measured and what the work would actually involve, so the decision can be
picked up later without redoing the investigation.

## Why it comes up

Several runtimes hand you an email as a byte stream rather than a buffer. In
[Cloudflare Email Workers](https://developers.cloudflare.com/email-routing/email-workers/runtime-api/)
the handler receives `message.raw` (a `ReadableStream`) and `message.rawSize`
(a number). The same shape appears with `fetch` bodies, Node's `stream/web`,
and S3/R2 object bodies.

## The workaround available today

Buffer the stream, then parse. One line, no library support needed:

```typescript
let parsed = new MessageParser().parse(
  new Uint8Array(await new Response(message.raw).arrayBuffer())
)
```

This is also what Cloudflare's own documentation recommends (their examples do
exactly this before handing the buffer to a parser). Message size is bounded by
Cloudflare's inbound limit, so the memory cost is bounded too.

An earlier iteration of this branch added a `parse_stream()` helper that did
precisely the above internally. It was removed: it buys one line of convenience
while implying an incremental capability the parser does not have, which is
worse than no API at all.

## Why the current parser cannot stream incrementally

The parser is random-access by design. Four properties depend on holding the
whole message in memory, and each is load-bearing rather than incidental:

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

3. **Absolute offsets.** Every `MessagePart` records `offset_header`,
   `offset_body` and `offset_end` into `raw_message`, and `Message.header_raw()`
   and `raw_body()` slice it on demand. These are part of the public API and
   match mail-parser's. Streaming means either dropping them or redefining them
   as relative-to-part.

4. **Backwards reads during recovery.** The recovery paths at the end of
   `parseImpl` re-read `rawMessage.subarray(part.offset_body, ...)` — bytes
   *behind* the cursor — to rebuild an interrupted nested message. A streaming
   parser has already discarded those.

## What a real implementation would involve

Roughly, a second parser rather than a modification of this one:

- **A push/pull API** distinct from `parse()`, e.g. emitting `onPartStart`,
  `onBodyChunk`, `onPartEnd` events, or an async iterator of parts. The
  existing `Message`/`MessagePart` tree stays as the buffered representation.
- **Boundary matching across chunk edges.** Retain a tail buffer of
  `boundary.length + 4` bytes between chunks so `--boundary` spanning a chunk
  edge is still found. `seekNextPart` currently scans arbitrarily far and
  rewinds when the boundary is absent — that rewind has to become "buffer until
  found or EOF".
- **Streaming transfer decoding.** Base64 and quoted-printable are already
  incremental state machines; they mainly need their rewind-on-failure paths
  replaced with a forward-only error signal, which changes recovery behavior on
  malformed input and would need its own corpus expectations.
- **Streaming charset decoding.** `TextDecoder` supports `{ stream: true }` for
  multi-byte charsets split across chunks. The ported single-byte tables in
  `src/mime/charset.tables.ts` are stateless and need no change.
- **An offset policy.** Either drop the offset fields from the streaming
  representation, or track them as running counters and accept that
  `header_raw()` / `raw_body()` are unavailable without the original bytes.
- **Test strategy.** Feed every message in `test/resources/eml` through chunk
  sizes 1, 7, 512 and 4096 and assert the streamed result matches the buffered
  parse. Chunk-size-independence is the property that matters, and the existing
  corpus already provides the inputs.

The realistic outcome is that a streaming parser converges on the buffered
result for well-formed mail but diverges on the malformed corpus, because most
of the recovery logic is defined in terms of re-reading. That divergence, not
the boundary scanning, is the hard design question to settle first.
