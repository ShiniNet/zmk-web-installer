export const SLIP_END = 0xc0;
export const SLIP_ESC = 0xdb;
export const SLIP_ESC_END = 0xdc;
export const SLIP_ESC_ESC = 0xdd;

/**
 * Encodes a payload using SLIP framing: 0xC0 + escaped(payload) + 0xC0.
 */
export function slipEncode(payload: Uint8Array): Uint8Array {
  const out: number[] = [SLIP_END];
  for (let i = 0; i < payload.length; i++) {
    const b = payload[i];
    if (b === SLIP_END) {
      out.push(SLIP_ESC, SLIP_ESC_END);
    } else if (b === SLIP_ESC) {
      out.push(SLIP_ESC, SLIP_ESC_ESC);
    } else {
      out.push(b);
    }
  }
  out.push(SLIP_END);
  return new Uint8Array(out);
}

/**
 * Streaming SLIP decoder that handles fragmented reads and empty delimiters.
 */
export class SlipDecoder {
  private buf: number[] = [];
  private escaping = false;

  push(chunk: Uint8Array, onFrame: (frame: Uint8Array) => void): void {
    for (let i = 0; i < chunk.length; i++) {
      const b = chunk[i];
      if (b === SLIP_END) {
        this.escaping = false;
        if (this.buf.length > 0) {
          onFrame(new Uint8Array(this.buf));
          this.buf = [];
        }
        continue;
      }

      if (this.escaping) {
        this.escaping = false;
        if (b === SLIP_ESC_END) {
          this.buf.push(SLIP_END);
        } else if (b === SLIP_ESC_ESC) {
          this.buf.push(SLIP_ESC);
        } else {
          // Malformed escape sequence: drop current partial frame
          this.buf = [];
        }
        continue;
      }

      if (b === SLIP_ESC) {
        this.escaping = true;
      } else {
        this.buf.push(b);
      }
    }
  }

  reset(): void {
    this.buf = [];
    this.escaping = false;
  }
}
