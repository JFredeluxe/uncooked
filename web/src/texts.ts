// Lyra texts in bursts. Each paragraph of a reply becomes its own bubble.

const LIST = /^\s*(?:[-*+]|\d+[.)])\s/;
const FENCE = /^\s*(?:```|~~~)/;
const HEADING = /^#{1,6}\s/;

/** Splits a reply into the texts to show, without breaking a list, table or code block apart. */
export function splitTexts(reply: string, most = 6): string[] {
  const blocks: string[] = [];
  let lines: string[] = [];
  let code = false;
  const close = () => {
    const block = lines.join('\n').trimEnd();
    if (block.trim()) blocks.push(block);
    lines = [];
  };
  for (const line of reply.split('\n')) {
    if (FENCE.test(line)) code = !code;
    if (!code && line.trim() === '') close();
    else lines.push(line);
  }
  close();

  const texts: string[] = [];
  for (const block of blocks) {
    const before = texts.at(-1);
    if (before !== undefined && belongs(block, before)) texts[texts.length - 1] = `${before}\n\n${block}`;
    else texts.push(block);
  }
  if (texts.length <= most) return texts;
  return [...texts.slice(0, most - 1), texts.slice(most - 1).join('\n\n')];
}

/** Whether a paragraph only makes sense in the same bubble as the one before. */
function belongs(block: string, before: string): boolean {
  const last = before.slice(before.lastIndexOf('\n') + 1);
  // A list goes with the line that introduces it, and with its own later items.
  if (LIST.test(block) && (last.endsWith(':') || LIST.test(last))) return true;
  // Indented text continues a list item.
  if (/^\s{2,}\S/.test(block) && before.split('\n').some((line) => LIST.test(line))) return true;
  // A heading never travels alone.
  return HEADING.test(before) && !before.includes('\n');
}
