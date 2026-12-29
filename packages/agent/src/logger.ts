/**
 * Stderr logger for human-readable status messages.
 *
 * All messages go to stderr so stdout remains JSON-only.
 * AI agents ignore stderr; human operators see it as debug info.
 */

/**
 * Write a prefixed log message to stderr, always on a single line.
 *
 * Messages can carry text from a facilitator or a page: control and format
 * characters become a space, so it can't forge log lines or drive the terminal.
 *
 * @param message - Human-readable message (no newline needed)
 */
export function log(message: string): void {
  process.stderr.write(`[paperwall] ${message.replace(/[\p{Cc}\p{Cf}\u2028\u2029]+/gu, ' ')}\n`);
}
