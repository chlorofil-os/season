/** `season://card/<cardId>` → the card id (DESKTOP.md §3.3); anything else → null. */
export function cardIdFromDeepLink(url: string): string | null {
  const m = /^season:\/\/card\/([A-Za-z0-9-]{1,64})\/?$/.exec(url.trim());
  return m ? m[1]! : null;
}

/** The deep link among a second instance's command-line arguments (Windows, Linux). */
export function deepLinkFromArgv(argv: readonly string[]): string | null {
  return argv.find((a) => a.startsWith("season://")) ?? null;
}
