/* Markdown → HTML for previews and AI replies. HTML-escape first, then transform. */
// ---------- minimal safe markdown renderer (HTML-escape first, then transform) ----------

export function esc(s: string): string {
  return s
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

export function inlineSafe(text: string): string {
  let out = esc(text);
  // inline code first (protect from later transforms)
  out = out.replace(/`([^`]+)`/g, (_m, c: string) => `<code>${c}</code>`);
  // bold
  out = out.replace(/\*\*([^*]+)\*\*/g, '<strong>$1</strong>');
  // italic
  out = out.replace(/(^|[^*])\*([^*\n]+)\*/g, '$1<em>$2</em>');
  // links — http/https only; target from raw text
  out = out.replace(/\[([^\]]+)\]\((https?:\/\/[^)\s]+)\)/g, (m, label: string, href: string) => {
    try {
      const u = new URL(href);
      if (u.protocol !== 'http:' && u.protocol !== 'https:') return m;
      return `<a href="${esc(href)}" target="_blank" rel="noopener noreferrer">${label}</a>`;
    } catch {
      return m;
    }
  });
  // bare http(s) urls
  out = out.replace(/(https?:\/\/[^\s<]+)/g, (m, href: string) => {
    try {
      const u = new URL(href);
      if (u.protocol !== 'http:' && u.protocol !== 'https:') return m;
      return `<a href="${esc(href)}" target="_blank" rel="noopener noreferrer">${href}</a>`;
    } catch {
      return m;
    }
  });
  return out;
}

export function renderMarkdown(src: string): string {
  const lines = src.split(/\r?\n/);
  const html: string[] = [];
  let i = 0;
  while (i < lines.length) {
    const line = lines[i];
    if (line.trim().startsWith('```')) {
      const buf: string[] = [];
      i++;
      while (i < lines.length && !lines[i].trim().startsWith('```')) {
        buf.push(lines[i]);
        i++;
      }
      i++;
      html.push(`<pre>${esc(buf.join('\n'))}</pre>`);
      continue;
    }
    const h = line.match(/^(#{1,4})\s+(.*)$/);
    if (h) {
      html.push(`<h${h[1].length}>${inlineSafe(h[2])}</h${h[1].length}>`);
      i++;
      continue;
    }
    if (/^\s*([-*+])\s+/.test(line)) {
      const items: string[] = [line.replace(/^\s*[-*+]\s+/, '')];
      i++;
      while (i < lines.length && /^\s*[-*+]\s+/.test(lines[i])) {
        items.push(lines[i].replace(/^\s*[-*+]\s+/, ''));
        i++;
      }
      html.push(`<ul>${items.map((it) => `<li>${inlineSafe(it)}</li>`).join('')}</ul>`);
      continue;
    }
    if (/^\s*\d+[.)]\s+/.test(line)) {
      const items: string[] = [line.replace(/^\s*\d+[.)]\s+/, '')];
      i++;
      while (i < lines.length && /^\s*\d+[.)]\s+/.test(lines[i])) {
        items.push(lines[i].replace(/^\s*\d+[.)]\s+/, ''));
        i++;
      }
      html.push(`<ol>${items.map((it) => `<li>${inlineSafe(it)}</li>`).join('')}</ol>`);
      continue;
    }
    if (/^\s*\|/.test(line) && i + 1 < lines.length && /^\s*\|[\s:|-]+\|?\s*$/.test(lines[i + 1])) {
      const splitRow = (row: string) =>
        row
          .trim()
          .replace(/^\|/, '')
          .replace(/\|$/, '')
          .split('|')
          .map((c) => c.trim());
      const head = splitRow(line);
      i += 2;
      const body: string[][] = [];
      while (i < lines.length && /^\s*\|/.test(lines[i])) {
        body.push(splitRow(lines[i]));
        i++;
      }
      html.push(
        `<table><thead><tr>${head.map((c) => `<th>${inlineSafe(c)}</th>`).join('')}</tr></thead><tbody>` +
          body.map((row) => `<tr>${row.map((c) => `<td>${inlineSafe(c)}</td>`).join('')}</tr>`).join('') +
          '</tbody></table>',
      );
      continue;
    }
    if (/^\s*>/.test(line)) {
      html.push(`<blockquote>${inlineSafe(line.replace(/^\s*>\s?/, ''))}</blockquote>`);
      i++;
      continue;
    }
    if (/^\s*(---+|\*\*\*+)\s*$/.test(line)) {
      html.push('<hr />');
      i++;
      continue;
    }
    if (line.trim() === '') {
      i++;
      continue;
    }
    html.push(`<p>${inlineSafe(line)}</p>`);
    i++;
  }
  return html.join('\n');
}

