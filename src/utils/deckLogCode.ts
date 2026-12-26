const DECKLOG_ORIGIN = 'https://decklog.bushiroad.com';
// Accept the official view URL or an exact public view code; never arbitrary
// URLs, query params, redirects, alternate hosts or path fragments.
export function parseDeckLogCode(input: unknown): string | null {
  if (typeof input !== 'string') return null;
  const text = input.trim();
  const candidate = /^[A-Za-z0-9]{4,10}$/.test(text)
    ? text
    : /^https:\/\/decklog\.bushiroad\.com\/view\/([A-Za-z0-9]{4,10})\/?$/.exec(text)?.[1];
  return candidate?.toUpperCase() ?? null;
}
export function decklogUrl(code: string): string { return DECKLOG_ORIGIN + '/view/' + code; }
