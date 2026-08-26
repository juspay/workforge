import { describe, it, expect } from 'vitest';
import { quoteForTerminal } from '../src/utils/strings.js';

const range = (from: number, to: number) =>
  Array.from({ length: to - from + 1 }, (_, i) => from + i);

describe('quoteForTerminal', () => {
  it('escapes DEL, the C1 controls and the bidirectional controls', () => {
    const codes = [
      ...range(0x7f, 0x9f),
      0x61c,
      0x200e,
      0x200f,
      ...range(0x202a, 0x202e),
      ...range(0x2066, 0x2069)
    ];

    for (const code of codes) {
      const hex = code.toString(16).padStart(4, '0');
      expect(quoteForTerminal(`a${String.fromCharCode(code)}b`)).toBe(`"a\\u${hex}b"`);
    }
  });

  it('keeps the JSON escapes and leaves ordinary text alone', () => {
    const escape = String.fromCharCode(0x1b);

    expect(quoteForTerminal(`echo "h\u00e9" ${escape}`)).toBe('"echo \\"h\u00e9\\" \\u001b"');
  });
});
