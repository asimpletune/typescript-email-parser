/*
 * A byte-level cursor over a raw message, used by the MIME parser.
 *
 * Ported from stalwartlabs/mail-parser (src/parsers/mod.rs)
 * SPDX-FileCopyrightText: 2020 Stalwart Labs LLC <hello@stalw.art>
 * SPDX-License-Identifier: Apache-2.0 OR MIT
 */
export class MessageStream {
  readonly data: Uint8Array
  private pos: number
  private restorePos: number

  constructor(data: Uint8Array) {
    this.data = data
    this.pos = 0
    this.restorePos = 0
  }

  /** Consumes and returns the next byte, or undefined at end of input */
  next(): number | undefined {
    const ch = this.pos < this.data.length ? this.data[this.pos] : undefined
    this.pos += 1
    return ch
  }

  /** Returns the next byte without consuming it */
  peek(): number | undefined {
    return this.pos < this.data.length ? this.data[this.pos] : undefined
  }

  /** Current offset, clamped to the input length */
  offset(): number {
    return Math.min(this.pos, this.data.length)
  }

  remaining(): number {
    return this.data.length - this.offset()
  }

  checkpoint(): void {
    this.restorePos = this.offset()
  }

  restore(): void {
    this.pos = this.restorePos
    this.restorePos = 0
  }

  reset(): void {
    this.restorePos = 0
  }

  peekBytes(len: number): Uint8Array | undefined {
    const pos = this.offset()
    return pos + len <= this.data.length ? this.data.subarray(pos, pos + len) : undefined
  }

  peekChar(ch: number): boolean {
    return this.peek() === ch
  }

  skipBytes(len: number): void {
    this.pos += len
  }

  trySkip(bytes: Uint8Array): boolean {
    const pos = this.offset()
    if (pos + bytes.length > this.data.length) return false
    for (let i = 0; i < bytes.length; i++) {
      if (this.data[pos + i] !== bytes[i]) return false
    }
    this.skipBytes(bytes.length)
    return true
  }

  trySkipChar(ch: number): boolean {
    if (this.peekChar(ch)) {
      this.next()
      return true
    }
    return false
  }

  bytes(start: number, end: number): Uint8Array {
    return this.data.subarray(start, end)
  }

  seekEnd(): void {
    this.pos = this.data.length
  }

  nextIsSpace(): boolean {
    const ch = this.next()
    return ch === 0x20 || ch === 0x09
  }

  peekNextIsSpace(): boolean {
    const ch = this.peek()
    return ch === 0x20 || ch === 0x09
  }

  tryNextIsSpace(): boolean {
    if (this.peekNextIsSpace()) {
      this.next()
      return true
    }
    return false
  }

  len(): number {
    return this.data.length
  }

  isEof(): boolean {
    return this.pos >= this.data.length
  }
}

/** ASCII whitespace test matching Rust's u8::is_ascii_whitespace */
export function isAsciiWhitespace(ch: number): boolean {
  return ch === 0x20 || ch === 0x09 || ch === 0x0A || ch === 0x0C || ch === 0x0D
}
