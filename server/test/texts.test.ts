import { describe, expect, it } from 'vitest';
import { splitTexts } from '../../web/src/texts.ts';

describe('texting in bursts', () => {
  it('turns paragraphs into separate texts', () => {
    expect(splitTexts('yeah u got this\n\nstart with the lab report')).toEqual(['yeah u got this', 'start with the lab report']);
    expect(splitTexts('one line')).toEqual(['one line']);
    expect(splitTexts('')).toEqual([]);
  });

  it('keeps a list with the line that introduces it', () => {
    expect(splitTexts('two things:\n\n- quiz\n\n- rent\n\nwant a plan?')).toEqual(['two things:\n\n- quiz\n\n- rent', 'want a plan?']);
    expect(splitTexts('ok\n\n1. read\n2. write')).toEqual(['ok', '1. read\n2. write']);
  });

  it('never cuts a code block or leaves a heading alone', () => {
    const code = '```\na = 1\n\nb = 2\n```';
    expect(splitTexts(`here:\n\n${code}`)).toEqual(['here:', code]);
    expect(splitTexts('## Plan\n\nstudy tonight')).toEqual(['## Plan\n\nstudy tonight']);
  });

  it('stops before it floods the screen', () => {
    const texts = splitTexts(['a', 'b', 'c', 'd', 'e'].join('\n\n'), 3);
    expect(texts).toEqual(['a', 'b', 'c\n\nd\n\ne']);
  });
});
