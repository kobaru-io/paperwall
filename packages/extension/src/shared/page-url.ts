/**
 * URL that identifies one page for payment purposes. An anchor such as `#part-2`
 * is a position in the same page, while `#/article` and `#!article` are routes
 * of a single-page app and count as different pages.
 */
export function pageUrl(url: string): string {
  const index = url.indexOf('#');
  if (index === -1 || /^#[/!]/.test(url.slice(index))) return url;
  return url.slice(0, index);
}
