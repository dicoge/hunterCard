export function referencePath(url: string): string | null {
  try {
    const parsed = new URL(url);
    return parsed.origin === 'https://hololive-official-cardgame.com'
      && /^\/wp-content\/images\/cardlist\/[a-zA-Z0-9_-]+\/[a-zA-Z0-9_-]+\.(png|jpe?g)$/i.test(parsed.pathname)
      && !parsed.search && !parsed.hash ? parsed.pathname : null;
  } catch { return null; }
}
