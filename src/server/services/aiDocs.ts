import { Document, Packer, Paragraph, HeadingLevel, Table, TableRow, TableCell, TextRun } from 'docx';
import * as XLSX from 'xlsx';

export interface DocSection {
  heading?: string;
  paragraphs?: string[];
  bullets?: string[];
  table?: { headers?: string[]; rows: (string | number)[][] };
}

export interface DocSpec {
  title?: string;
  subtitle?: string;
  sections?: DocSection[];
}

function headingLevel(level: number) {
  return [HeadingLevel.HEADING_1, HeadingLevel.HEADING_2, HeadingLevel.HEADING_3][Math.min(Math.max(level, 1), 3) - 1];
}

export async function buildDocx(spec: DocSpec): Promise<Buffer> {
  const children: (Paragraph | Table)[] = [];
  if (spec.title) {
    children.push(new Paragraph({ text: String(spec.title), heading: HeadingLevel.TITLE }));
  }
  if (spec.subtitle) {
    children.push(new Paragraph({ children: [new TextRun({ text: String(spec.subtitle), italics: true })] }));
  }
  for (const section of spec.sections || []) {
    if (section.heading) {
      children.push(new Paragraph({ text: String(section.heading), heading: headingLevel(1) }));
    }
    for (const para of section.paragraphs || []) {
      if (String(para).trim()) children.push(new Paragraph({ text: String(para) }));
    }
    for (const bullet of section.bullets || []) {
      if (String(bullet).trim()) children.push(new Paragraph({ text: String(bullet), bullet: { level: 0 } }));
    }
    if (section.table && section.table.rows?.length) {
      const headers = section.table.headers || [];
      const rows = [
        ...(headers.length ? [headers.map((h) => String(h))] : []),
        ...section.table.rows.map((row) => row.map((cell) => String(cell ?? ''))),
      ];
      children.push(
        new Table({
          rows: rows.map(
            (row, rowIndex) =>
              new TableRow({
                children: row.map(
                  (cell) =>
                    new TableCell({
                      children: [new Paragraph({ children: [new TextRun({ text: cell, bold: rowIndex === 0 && headers.length > 0 })] })],
                    }),
                ),
              }),
          ),
        }),
      );
    }
  }
  const doc = new Document({ sections: [{ children }] });
  return Packer.toBuffer(doc);
}

export interface SheetSpec {
  name?: string;
  headers?: string[];
  rows?: (string | number | null)[][];
}

export function buildXlsx(sheets: SheetSpec[]): Buffer {
  const wb = XLSX.utils.book_new();
  const list = sheets?.length ? sheets : [{ name: 'Sheet1', rows: [] }];
  list.forEach((sheet, index) => {
    const rows = [...(sheet.headers?.length ? [sheet.headers] : []), ...(sheet.rows || [])];
    const ws = XLSX.utils.aoa_to_sheet(rows);
    const name = String(sheet.name || `Sheet${index + 1}`).slice(0, 31) || `Sheet${index + 1}`;
    XLSX.utils.book_append_sheet(wb, ws, name);
  });
  return XLSX.write(wb, { type: 'buffer', bookType: 'xlsx' }) as Buffer;
}
