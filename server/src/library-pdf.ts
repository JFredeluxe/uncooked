// Reads PDF text with `unpdf`, a small pure-JavaScript PDF reader, if it is installed.
// It is loaded only when the server starts. If it is missing, Vault still keeps PDFs and
// finds them by name and tag, and says plainly that their text is not searchable yet.
import { MAX_PAGES, type PdfReader } from './library-extract.ts';

const TIMEOUT_MS = 30_000;
const MAX_IMAGE_PIXELS = 16_777_216;

interface UnPdf {
  getDocumentProxy(data: Uint8Array, options?: { maxImageSize?: number }): Promise<{ numPages: number }>;
  extractText(pdf: { numPages: number }, options: { mergePages: false }): Promise<{ text: string[] }>;
}

export async function loadPdfReader(): Promise<PdfReader | undefined> {
  let unpdf: UnPdf;
  try {
    // Named in a variable so the build does not require the package to exist.
    const name = 'unpdf';
    unpdf = (await import(name)) as UnPdf;
  } catch {
    return undefined;
  }
  return async (data) => {
    const pdf = await unpdf.getDocumentProxy(new Uint8Array(data), { maxImageSize: MAX_IMAGE_PIXELS });
    if (pdf.numPages > MAX_PAGES) throw new Error(`${pdf.numPages} pages`);
    let timer: NodeJS.Timeout | undefined;
    try {
      const { text } = await Promise.race([
        unpdf.extractText(pdf, { mergePages: false }),
        new Promise<never>((_, reject) => {
          timer = setTimeout(() => reject(new Error('timed out')), TIMEOUT_MS);
        }),
      ]);
      return text;
    } finally {
      clearTimeout(timer);
    }
  };
}
