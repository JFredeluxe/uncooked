import { describe, expect, it } from 'vitest';
import { nextChunk, speakable } from '../../web/src/call/speech.ts';

describe('reading replies aloud', () => {
  it('drops markup and emoji', () => {
    expect(speakable('**Econ quiz** is [here](http://x.y) 🎉\n- bring `ID`')).toBe('Econ quiz is here \nbring ID');
  });

  it('waits for a finished sentence while the reply is still arriving', () => {
    expect(nextChunk('The quiz is at 3.', 0, false)).toEqual({ chunk: '', end: 0 });
    expect(nextChunk('The fee is $3.50 and it is due. Want a', 0, false)).toEqual({ chunk: 'The fee is $3.50 and it is due.', end: 31 });
    expect(nextChunk('Done. Want a reminder?', 5, true).chunk).toBe('Want a reminder?');
  });

  it('keeps each chunk short enough for the server', () => {
    const long = 'word '.repeat(600);
    expect(nextChunk(long, 0, true).chunk.length).toBeLessThanOrEqual(1000);
  });
});
