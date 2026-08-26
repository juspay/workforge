/**
 * String utility functions
 */

/**
 * Render a value safely on a single terminal line.
 *
 * Environment values may legitimately contain newlines, carriage returns and
 * tabs. Printed raw they break the diff layout and, worse, corrupt inquirer's
 * checkbox list — so the user can end up approving something other than what
 * they appear to be looking at. Control characters are escaped visibly rather
 * than stripped, so nothing silently disappears from the preview.
 *
 * @param value - Raw value
 * @returns Single-line representation
 *
 * @example
 * toSingleLine('line1\nline2')
 * // Returns: 'line1\\nline2'
 */
export function toSingleLine(value: string): string {
  return value
    .replace(/\\/g, '\\\\')
    .replace(/\r/g, '\\r')
    .replace(/\n/g, '\\n')
    .replace(/\t/g, '\\t')
    // Remaining C0 controls (and DEL) have no printable form.
    // eslint-disable-next-line no-control-regex
    .replace(/[\x00-\x08\x0B\x0C\x0E-\x1F\x7F]/g, '?');
}

/**
 * Convert any string to kebab-case format
 *
 * Handles:
 * - Multiple spaces
 * - Underscores
 * - Special characters
 * - Mixed case
 * - Already kebab-case strings (idempotent)
 *
 * @param input - String to convert
 * @returns Kebab-case string
 *
 * @example
 * toKebabCase('Switch Merchants should match Mobile app')
 * // Returns: 'switch-merchants-should-match-mobile-app'
 *
 * toKebabCase('my_feature_name')
 * // Returns: 'my-feature-name'
 *
 * toKebabCase('Fix: Bug #123')
 * // Returns: 'fix-bug-123'
 */
export function toKebabCase(input: string): string {
  return input
    .trim()                              // Remove leading/trailing whitespace
    .toLowerCase()                       // Convert to lowercase
    .replace(/[\s_]+/g, '-')            // Replace spaces and underscores with hyphens
    .replace(/[^a-z0-9\-]/g, '')        // Remove all non-alphanumeric except hyphens
    .replace(/-+/g, '-')                // Collapse multiple hyphens to single
    .replace(/^-+|-+$/g, '');           // Remove leading/trailing hyphens
}

/**
 * Quote repository-supplied text before showing it to someone who is asked to
 * approve it, so the terminal cannot reorder or hide any of it.
 *
 * JSON.stringify escapes quotes, backslashes, C0 controls (U+0000 to U+001F)
 * and lone surrogates. Also escaped here: DEL (U+007F), the C1 controls (U+0080
 * to U+009F) and the bidirectional controls U+061C, U+200E, U+200F, U+202A to
 * U+202E and U+2066 to U+2069. Everything else is shown as it is.
 */
export function quoteForTerminal(text: string): string {
  return JSON.stringify(text).replace(
    /[\u007f-\u009f\u061c\u200e\u200f\u202a-\u202e\u2066-\u2069]/g,
    (char) => `\\u${char.charCodeAt(0).toString(16).padStart(4, '0')}`
  );
}
