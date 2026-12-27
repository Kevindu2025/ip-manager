import zlib from 'zlib';

/**
 * Text extraction for Office/OpenDocument files (docx, pptx, xlsx, odt, ods)
 * straight from the OOXML zip container, so the model can read uploaded
 * documents without an external converter.
 */

interface ZipEntry {
  name: string;
  method: number;
  compressedSize: number;
  localOffset: number;
}

function readEntries(buf: Buffer): ZipEntry[] {
  let eocd = -1;
  for (let i = buf.length - 22; i >= Math.max(0, buf.length - 65557); i--) {
    if (buf.readUInt32LE(i) === 0x06054b50) {
      eocd = i;
      break;
    }
  }
  if (eocd < 0) return [];
  const count = buf.readUInt16LE(eocd + 10);
  let offset = buf.readUInt32LE(eocd + 16);
  const entries: ZipEntry[] = [];
  for (let i = 0; i < count && offset + 46 <= buf.length; i++) {
    if (buf.readUInt32LE(offset) !== 0x02014b50) break;
    const method = buf.readUInt16LE(offset + 10);
    const compressedSize = buf.readUInt32LE(offset + 20);
    const nameLen = buf.readUInt16LE(offset + 28);
    const extraLen = buf.readUInt16LE(offset + 30);
    const commentLen = buf.readUInt16LE(offset + 32);
    const localOffset = buf.readUInt32LE(offset + 42);
    const name = buf.toString('utf8', offset + 46, offset + 46 + nameLen);
    entries.push({ name, method, compressedSize, localOffset });
    offset += 46 + nameLen + extraLen + commentLen;
  }
  return entries;
}

function readEntry(buf: Buffer, entry: ZipEntry): Buffer | null {
  const offset = entry.localOffset;
  if (offset + 30 > buf.length || buf.readUInt32LE(offset) !== 0x04034b50) return null;
  const nameLen = buf.readUInt16LE(offset + 26);
  const extraLen = buf.readUInt16LE(offset + 28);
  const start = offset + 30 + nameLen + extraLen;
  const data = buf.subarray(start, start + entry.compressedSize);
  try {
    if (entry.method === 0) return Buffer.from(data);
    if (entry.method === 8) return zlib.inflateRawSync(data);
  } catch {
    return null;
  }
  return null;
}

function decodeXml(xml: string): string {
  return xml
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&apos;/g, "'")
    .replace(/&amp;/g, '&')
    .replace(/&#x([0-9a-fA-F]+);/g, (_m, h) => String.fromCodePoint(parseInt(h, 16)))
    .replace(/&#(\d+);/g, (_m, d) => String.fromCodePoint(Number(d)));
}

function stripTags(xml: string): string {
  return decodeXml(xml.replace(/<[^>]+>/g, ''))
    .replace(/[ \t]+/g, ' ')
    .trim();
}

function docxText(entries: Map<string, Buffer>): string {
  const doc = entries.get('word/document.xml');
  if (!doc) return '';
  const xml = doc.toString('utf8');
  return xml
    .split(/<\/w:p>/)
    .map((para) => {
      const parts = para.match(/<w:t[^>]*>[\s\S]*?<\/w:t>/g) || [];
      return parts.map((p) => stripTags(p)).join('');
    })
    .filter((line) => line.trim().length > 0)
    .join('\n');
}

function pptxText(entries: Map<string, Buffer>): string {
  const slides = [...entries.keys()]
    .filter((n) => /^ppt\/slides\/slide\d+\.xml$/.test(n))
    .sort((a, b) => Number(a.match(/slide(\d+)/)![1]) - Number(b.match(/slide(\d+)/)![1]));
  return slides
    .map((name, i) => {
      const xml = entries.get(name)!.toString('utf8');
      const paras = xml
        .split(/<\/a:p>/)
        .map((p) => (p.match(/<a:t[^>]*>[\s\S]*?<\/a:t>/g) || []).map((t) => stripTags(t)).join(''))
        .filter((t) => t.trim().length > 0)
        .join('\n');
      return `## 第 ${i + 1} 页\n${paras}`;
    })
    .join('\n\n');
}

function xlsxText(entries: Map<string, Buffer>): string {
  const shared: string[] = [];
  const sharedXml = entries.get('xl/sharedStrings.xml')?.toString('utf8') || '';
  for (const si of sharedXml.match(/<si>[\s\S]*?<\/si>/g) || []) shared.push(stripTags(si));
  const sheets = [...entries.keys()]
    .filter((n) => /^xl\/worksheets\/sheet\d+\.xml$/.test(n))
    .sort();
  return sheets
    .map((name, i) => {
      const xml = entries.get(name)!.toString('utf8');
      const rows = (xml.match(/<row[^>]*>[\s\S]*?<\/row>/g) || []).map((row) => {
        const cells = (row.match(/<c[^>]*>[\s\S]*?<\/c>|<c[^>]*\/>/g) || []).map((cell) => {
          const isShared = /t="s"/.test(cell);
          const raw = cell.match(/<v>([\s\S]*?)<\/v>/)?.[1] ?? '';
          if (isShared) return shared[Number(raw)] ?? '';
          const inline = cell.match(/<is>[\s\S]*?<\/is>/);
          if (inline) return stripTags(inline[0]);
          return stripTags(raw);
        });
        return cells.join('\t');
      });
      return `## 工作表 ${i + 1}\n${rows.join('\n')}`;
    })
    .join('\n\n');
}

function odfText(entries: Map<string, Buffer>): string {
  const xml = entries.get('content.xml')?.toString('utf8');
  if (!xml) return '';
  return xml
    .split(/<\/text:(?:p|h)>/)
    .map((p) => stripTags(p))
    .filter((line) => line.trim().length > 0)
    .join('\n');
}

export const OFFICE_EXTS = ['.docx', '.pptx', '.xlsx', '.odt', '.ods', '.odp'];

export function officeToText(buf: Buffer, filename: string): string | null {
  const lower = filename.toLowerCase();
  if (!OFFICE_EXTS.some((ext) => lower.endsWith(ext))) return null;
  if (buf.length < 22 || buf.readUInt32LE(0) !== 0x04034b50) return null;
  const entries = new Map<string, Buffer>();
  for (const entry of readEntries(buf)) {
    const data = readEntry(buf, entry);
    if (data) entries.set(entry.name, data);
  }
  if (lower.endsWith('.docx')) return docxText(entries);
  if (lower.endsWith('.pptx')) return pptxText(entries);
  if (lower.endsWith('.xlsx')) return xlsxText(entries);
  return odfText(entries);
}

function cellEscape(s: string): string {
  return s.replace(/\|/g, '\|').replace(/\n/g, ' ').trim();
}

function sheetMarkdown(buf: Buffer): string {
  const entries = new Map<string, Buffer>();
  for (const entry of readEntries(buf)) {
    const data = readEntry(buf, entry);
    if (data) entries.set(entry.name, data);
  }
  const shared: string[] = [];
  const sharedXml = entries.get('xl/sharedStrings.xml')?.toString('utf8') || '';
  for (const si of sharedXml.match(/<si>[\s\S]*?<\/si>/g) || []) shared.push(stripTags(si));
  const sheets = [...entries.keys()]
    .filter((n) => /^xl\/worksheets\/sheet\d+\.xml$/.test(n))
    .sort();
  const parts: string[] = [];
  for (const [idx, name] of sheets.entries()) {
    const xml = entries.get(name)!.toString('utf8');
    const rows = (xml.match(/<row[^>]*>[\s\S]*?<\/row>/g) || []).map((row) => {
      const cells = (row.match(/<c[^>]*>[\s\S]*?<\/c>|<c[^>]*\/>/g) || []).map((cell) => {
        const isShared = /t="s"/.test(cell);
        const raw = cell.match(/<v>([\s\S]*?)<\/v>/)?.[1] ?? '';
        if (isShared) return cellEscape(shared[Number(raw)] ?? '');
        const inline = cell.match(/<is>[\s\S]*?<\/is>/);
        if (inline) return cellEscape(stripTags(inline[0]));
        return cellEscape(stripTags(raw));
      });
      return cells;
    });
    if (rows.length === 0) continue;
    const width = Math.max(...rows.map((r) => r.length));
    const pad = (r: string[]) => [...r, ...Array(width - r.length).fill('')];
    const lines = [`### 工作表 ${idx + 1}`, '', `| ${pad(rows[0]).join(' | ')} |`, `| ${Array(width).fill('---').join(' | ')} |`];
    for (const row of rows.slice(1)) lines.push(`| ${pad(row).join(' | ')} |`);
    parts.push(lines.join('\n'));
  }
  return parts.join('\n\n');
}

/** Office documents rendered as Markdown, for the file preview panel. */
export function officeToMarkdown(buf: Buffer, filename: string): string | null {
  const lower = filename.toLowerCase();
  if (lower.endsWith('.xlsx')) return sheetMarkdown(buf);
  const text = officeToText(buf, filename);
  if (text == null) return null;
  if (lower.endsWith('.docx')) {
    return text
      .split('\n')
      .map((line) => line.trim())
      .filter(Boolean)
      .join('\n\n');
  }
  return text;
}
