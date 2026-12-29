// -- Public API -------------------------------------------------------

/**
 * The publisher key of a page, from its current name and from the deprecated
 * "site key" one, which SDK 0.2.0 and 0.3.0 send alone. The first non-blank one
 * wins, publisher key first, except that a secret API key under either name is
 * returned so that it gets refused. Page data is untrusted: non-strings are
 * ignored.
 */
export function resolvePublisherKey(publisherKey: unknown, deprecatedSiteKey: unknown): string | undefined {
  const keys = [publisherKey, deprecatedSiteKey]
    .map((key) => (typeof key === 'string' ? key.trim() : ''))
    .filter((key) => key !== '');
  return keys.find(isSecretApiKey) ?? keys[0];
}

/**
 * Same check as the SDK. Also matches keys pasted with a prefix, quotes,
 * whitespace or invisible characters.
 */
export function isSecretApiKey(value: string): boolean {
  return /kbr_(live|test)_/i.test(value.replace(/[\s\p{Cf}]/gu, ''));
}
