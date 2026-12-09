// Turning a reply that is still being written into chunks that can be spoken.

/** Strips the markup that would sound odd read aloud. */
export function speakable(text: string): string {
  return text
    .replace(/```[\s\S]*?```/g, ' ')
    .replace(/\[([^\]]*)\]\([^)]*\)/g, '$1')
    .replace(/https?:\/\/\S+/g, 'a link')
    .replace(/^\s*(?:[-*+]|#{1,6})\s+/gm, '')
    .replace(/[*_`~|>]/g, '')
    .replace(/\p{Extended_Pictographic}|️|‍/gu, '')
    .replace(/[ \t]+/g, ' ')
    .trim();
}

/**
 * The finished sentences in `text` after position `from`. While the reply is
 * still arriving, a sentence only counts once something follows it.
 */
export function nextChunk(text: string, from: number, done: boolean): { chunk: string; end: number } {
  const rest = text.slice(from);
  let end = done ? rest.length : 0;
  if (!done) {
    const boundary = /[.!?…:](?=\s)|\n/g;
    for (let match = boundary.exec(rest); match; match = boundary.exec(rest)) end = match.index + match[0].length;
  }
  // The server speaks a limited amount per request.
  if (end > 1000) end = rest.lastIndexOf(' ', 1000) > 0 ? rest.lastIndexOf(' ', 1000) : 1000;
  return { chunk: speakable(rest.slice(0, end)), end: from + end };
}
