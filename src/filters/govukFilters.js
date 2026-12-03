/*
 * govukMarkdown and govukDateTime, ported from @x-govuk/govuk-prototype-filters (MIT).
 * That package requires govuk-prototype-kit at runtime, which brings a large set of
 * prototyping dependencies into the production image. We only need these two filters.
 *
 * The upstream licence applies to the ported code and must stay with it:
 *
 * The MIT License
 *
 * Copyright (c) 2023 X-GOVUK
 *
 * Permission is hereby granted, free of charge, to any person obtaining a copy of
 * this software and associated documentation files (the "Software"), to deal in
 * the Software without restriction, including without limitation the rights to
 * use, copy, modify, merge, publish, distribute, sublicense, and/or sell copies
 * of the Software, and to permit persons to whom the Software is furnished to do
 * so, subject to the following conditions:
 *
 * The above copyright notice and this permission notice shall be included in all
 * copies or substantial portions of the Software.
 *
 * THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR
 * IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY,
 * FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT. IN NO EVENT SHALL THE
 * AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER
 * LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING FROM,
 * OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN THE
 * SOFTWARE.
 */
import markedGovukMarkdown from 'govuk-markdown'
import { DateTime, Settings } from 'luxon'
import { marked } from 'marked'
import { markedSmartypants } from 'marked-smartypants'

Settings.defaultLocale = 'en-GB'
Settings.throwOnInvalid = true

// Register Smartypants once, not on every filter call
marked.use(markedSmartypants())

const normalize = (value, defaultValue) =>
  value === null || value === undefined || value === false ? defaultValue : value

/**
 * Convert a Markdown string into HTML with GOV.UK typography classes
 *
 * @param {string} string - Markdown
 * @param {object} [kwargs]
 * @param {string} [kwargs.headingsStartWith] - Starting heading size
 * @param {boolean} [kwargs.inline] - Render without wrapping block tags
 * @returns {string} HTML
 */
export function govukMarkdown (string, kwargs) {
  string = normalize(string, '')
  const { inline = false, ...options } = kwargs ?? {}

  // Reset marked to default state
  marked.defaults = {}
  marked.use(markedGovukMarkdown({ headingsStartWith: 'xl', ...options }))

  return inline ? marked.parseInline(string) : marked(string)
}

function govukDate (string, { showWeekday = false, truncate = false } = {}) {
  try {
    const dateHasNoDay = /^\d{4}-(?:[0]\d|1[0-2])$/.test(string)
    const date = DateTime.fromISO(string).toJSDate()

    return new Intl.DateTimeFormat('en-GB', {
      ...(showWeekday && { weekday: truncate ? 'short' : 'long' }),
      year: 'numeric',
      month: truncate ? 'short' : 'long',
      ...(!dateHasNoDay && { day: 'numeric' })
    }).format(date).replace(/Sept\s/, 'Sep ')
  } catch (error) {
    return error.message.split(':')[0]
  }
}

function govukTime (string) {
  try {
    const date = DateTime.fromISO(string)
    const time = `${date.toFormat('h:mm').replace(':00', '')}${date.toFormat('a').toLowerCase()}`

    if (time === '12am') return '12am (midnight)'
    if (time === '12pm') return '12pm (midday)'
    return time
  } catch (error) {
    return error.message.split(':')[0]
  }
}

/**
 * Convert an ISO 8601 string into a GOV.UK style date and time
 *
 * @example govukDateTime('2021-08-17T18:30:00') // 17 August 2021 at 6:30pm
 * @param {string} string - ISO 8601 date, time, or date and time
 * @param {object} [kwargs]
 * @param {boolean} [kwargs.showWeekday] - Show day of the week
 * @param {boolean} [kwargs.timeFirst] - Show time before date
 * @param {boolean} [kwargs.truncate] - Truncate month name
 * @returns {string} Human readable date
 */
export function govukDateTime (string, kwargs) {
  string = normalize(string, '')
  if (string === 'today' || string === 'now') {
    string = DateTime.now().toString()
  }

  const components = string.split('T')
  if (components.length === 2) {
    const date = govukDate(components[0], kwargs)
    const time = govukTime(components[1])
    return kwargs?.timeFirst ? `${time} on ${date}` : `${date} at ${time}`
  }

  return string.includes(':') ? govukTime(string) : govukDate(string)
}
