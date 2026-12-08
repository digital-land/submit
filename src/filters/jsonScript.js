import nunjucks from 'nunjucks'

const UNSAFE_IN_SCRIPT = {
  '<': '\\u003c',
  '>': '\\u003e',
  '&': '\\u0026',
  '\u2028': '\\u2028',
  '\u2029': '\\u2029'
}

const UNSAFE_PATTERN = /[<>&\u2028\u2029]/g

/**
 * Serialises a value as JSON that is safe to embed inside an inline `<script>` element.
 *
 * `JSON.stringify` leaves `<`, `>` and `&` as they are, so a string containing `</script>`
 * would close the script element early. Those characters (and the U+2028/U+2029 line
 * separators) are written as `\uXXXX` escapes instead, which parse to the same value.
 *
 * Usage: `geometries: {{ geometries | jsonScript }}` (no `| safe` needed).
 *
 * @param {*} value
 * @returns {object} nunjucks SafeString
 */
export function jsonScript (value) {
  const json = JSON.stringify(value ?? null).replace(UNSAFE_PATTERN, (ch) => UNSAFE_IN_SCRIPT[ch])
  return new nunjucks.runtime.SafeString(json)
}

export default jsonScript
