/**
 * @module html-utils
 *
 * @description Helpers for building small HTML fragments in middleware.
 *
 * Values coming from URLs, Datasette or the Platform API are untrusted, so anything
 * interpolated into an `html:` value (or anything else rendered with `| safe`) must go
 * through {@link escapeHtml} first. Prefer passing `text:` to GOV.UK components where
 * no markup is needed.
 */

import nunjucks from 'nunjucks'

/**
 * HTML-escapes a value for use in element content or a quoted attribute.
 *
 * @param {*} value
 * @returns {string} escaped string (`''` for `null`/`undefined`)
 */
export function escapeHtml (value) {
  return nunjucks.lib.escape(String(value ?? ''))
}

/**
 * Returns the value if it is an absolute `http:` or `https:` URL, otherwise `null`.
 *
 * @param {*} value
 * @returns {string|null}
 */
export function httpUrlOrNull (value) {
  if (typeof value !== 'string') return null
  try {
    const { protocol } = new URL(value)
    return protocol === 'http:' || protocol === 'https:' ? value : null
  } catch {
    return null
  }
}

/**
 * Builds a link to an external URL. Falls back to escaped text when the value is not an
 * `http(s)` URL, so a `javascript:` or malformed value is never placed in an `href`.
 *
 * @param {*} url
 * @param {object} [options]
 * @param {*} [options.text] link text, defaults to the URL
 * @param {boolean} [options.newTab] open in a new tab (adds `target`, `rel` and an `aria-label`)
 * @returns {string} HTML
 */
export function externalLink (url, { text = url, newTab = false } = {}) {
  const href = httpUrlOrNull(url)
  if (!href) return escapeHtml(text)

  const attributes = [`href="${escapeHtml(href)}"`]
  if (newTab) {
    attributes.push('target="_blank"', 'rel="noopener noreferrer"', `aria-label="${escapeHtml(text)} (opens in new tab)"`)
  }
  return `<a ${attributes.join(' ')}>${escapeHtml(text)}</a>`
}
