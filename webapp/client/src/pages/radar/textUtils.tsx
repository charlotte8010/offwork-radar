import React from 'react';

const URL_RE = /(https?:\/\/[^\s\u4e00-\u9fff<>"'）)】\]，。；！？、]+)/g;

function splitKeywords(query?: string): string[] {
  if (!query) return [];
  return query
    .trim()
    .split(/\s+/)
    .map((k: string) => k.trim())
    .filter((k: string) => k.length > 0);
}

function escapeRegExp(str: string): string {
  return str.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

export function renderHighlightedText(text: string, query?: string): React.ReactNode {
  if (!text) return text;
  const keywords: string[] = splitKeywords(query);
  if (keywords.length === 0) return text;

  const pattern = new RegExp(`(${keywords.map(escapeRegExp).join('|')})`, 'gi');
  const parts: string[] = text.split(pattern);
  if (parts.length <= 1) return text;

  return parts.map((part: string, idx: number) => {
    const matched: boolean = keywords.some(
      (kw: string) => kw.toLowerCase() === part.toLowerCase(),
    );
    if (matched) {
      return (
        <mark key={idx} className="rounded bg-[#FEF08A] px-0.5 text-[#1E293B]">
          {part}
        </mark>
      );
    }
    return <React.Fragment key={idx}>{part}</React.Fragment>;
  });
}

export function renderRichText(
  text: string,
  options: {
    toLingxiUrl: (url: string) => string;
    shouldOpenBlank: (url: string) => boolean;
    query?: string;
  },
): React.ReactNode {
  if (!text) return text;
  const parts: string[] = text.split(URL_RE);
  if (parts.length <= 1) {
    return renderHighlightedText(text, options.query);
  }

  return parts.map((part: string, idx: number) => {
    if (idx % 2 === 1 && /^https?:\/\//i.test(part)) {
      const href: string = options.toLingxiUrl(part);
      const blank: boolean = options.shouldOpenBlank(part);
      return (
        <a
          key={idx}
          href={href}
          target={blank ? '_blank' : undefined}
          rel={blank ? 'noopener noreferrer' : undefined}
          onClick={(e: React.MouseEvent<HTMLAnchorElement>) => e.stopPropagation()}
          className="break-all text-[#2563EB] underline-offset-2 hover:underline"
        >
          {renderHighlightedText(part, options.query)}
        </a>
      );
    }
    return (
      <React.Fragment key={idx}>{renderHighlightedText(part, options.query)}</React.Fragment>
    );
  });
}
