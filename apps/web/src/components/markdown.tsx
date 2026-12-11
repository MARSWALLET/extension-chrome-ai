"use client";

import { memo, useMemo } from "react";
import { Marked } from "marked";

function escapeHtml(text: string): string {
  return text
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;")
    .replaceAll("'", "&#39;");
}

const markedInstance = new Marked({
  gfm: true,
  breaks: true,
  renderer: {
    html({ text }) {
      return escapeHtml(text);
    },
    link({ href, title, tokens }) {
      const text = this.parser.parseInline(tokens);
      const safeHref = href && /^(https?:|mailto:|\/)/i.test(href) ? escapeHtml(href) : "#";
      const titleAttr = title ? ` title="${escapeHtml(title)}"` : "";
      return `<a href="${safeHref}"${titleAttr} target="_blank" rel="noopener noreferrer" class="underline underline-offset-2 text-primary hover:opacity-80">${text}</a>`;
    },
    table(token) {
      let header = "";
      let body = "";
      let headerCells = "";
      for (const cell of token.header) {
        headerCells += this.tablecell(cell);
      }
      header = `<tr>${headerCells}</tr>`;
      for (const row of token.rows) {
        let rowCells = "";
        for (const cell of row) {
          rowCells += this.tablecell(cell);
        }
        body += `<tr>${rowCells}</tr>`;
      }
      return `<div class="my-2.5 w-full overflow-x-auto rounded-lg border border-border"><table class="w-full border-collapse text-xs"><thead>${header}</thead>${body ? `<tbody>${body}</tbody>` : ""}</table></div>`;
    },
  },
});

export const Markdown = memo(function Markdown({ content }: { content: string }) {
  const html = useMemo(() => {
    const rendered = markedInstance.parse(content);
    return typeof rendered === "string" ? rendered : "";
  }, [content]);

  return (
    <div
      className="markdown-body text-sm leading-relaxed break-words [&>p]:my-2 [&>p:first-child]:mt-0 [&>p:last-child]:mb-0 [&>ul]:my-2 [&>ul]:list-disc [&>ul]:pl-5 [&>ol]:my-2 [&>ol]:list-decimal [&>ol]:pl-5 [&_li]:my-0.5 [&>h1]:mt-3 [&>h1]:mb-1.5 [&>h1]:text-base [&>h1]:font-semibold [&>h2]:mt-3 [&>h2]:mb-1.5 [&>h2]:text-sm [&>h2]:font-semibold [&>h3]:mt-2 [&>h3]:mb-1 [&>h3]:text-sm [&>h3]:font-medium [&>pre]:my-2 [&>pre]:overflow-x-auto [&>pre]:rounded-md [&>pre]:bg-muted [&>pre]:p-3 [&>pre]:text-xs [&_code]:rounded [&_code]:bg-muted [&_code]:px-1 [&_code]:py-0.5 [&_code]:font-mono [&_code]:text-xs [&>pre_code]:bg-transparent [&>pre_code]:p-0 [&>blockquote]:my-2 [&>blockquote]:border-l-2 [&>blockquote]:border-border [&>blockquote]:pl-3 [&>blockquote]:text-muted-foreground [&_th]:border-b [&_th]:border-r [&_th:last-child]:border-r-0 [&_th]:border-border [&_th]:bg-muted/60 [&_th]:px-2.5 [&_th]:py-1.5 [&_th]:text-left [&_th]:font-semibold [&_td]:border-b [&_td]:border-r [&_td:last-child]:border-r-0 [&_tr:last-child_td]:border-b-0 [&_td]:border-border [&_td]:px-2.5 [&_td]:py-1.5"
      dangerouslySetInnerHTML={{ __html: html }}
    />
  );
});
