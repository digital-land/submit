#!/usr/bin/env node
/**
 * Turns `npm audit --json` output into a markdown summary for the security-scan job summary.
 *
 * Replaces the npm-audit-markdown package, which is unmaintained and pulls in a vulnerable
 * update-notifier/got chain that npm audit itself then reports.
 *
 * Usage:
 *   npm audit --json > npm-audit-report.json
 *   node scripts/npm-audit-markdown.js npm-audit-report.json > npm-audit-report.md
 */
import fs from 'node:fs'

const severities = ['critical', 'high', 'moderate', 'low', 'info']

const escapeCell = (value) => String(value ?? '').replace(/\|/g, '\\|').replace(/\r?\n/g, ' ')

const describeFix = (fixAvailable) => {
  if (fixAvailable === true) return 'yes'
  if (!fixAvailable) return 'no'
  return `${fixAvailable.name}@${fixAvailable.version}${fixAvailable.isSemVerMajor ? ' (major)' : ''}`
}

const describeVia = (via) => via
  .map((entry) => typeof entry === 'string' ? `via ${entry}` : entry.url ? `[${entry.title}](${entry.url})` : entry.title)
  .join('<br>')

export const toMarkdown = (report) => {
  const counts = report.metadata?.vulnerabilities ?? {}
  const lines = ['# npm audit report', '']

  lines.push('| Severity | Count |', '| --- | --- |')
  for (const severity of severities) lines.push(`| ${severity} | ${counts[severity] ?? 0} |`)
  lines.push(`| **total** | **${counts.total ?? 0}** |`, '')

  const vulnerabilities = Object.values(report.vulnerabilities ?? {})
    .sort((a, b) => severities.indexOf(a.severity) - severities.indexOf(b.severity) || a.name.localeCompare(b.name))

  if (vulnerabilities.length === 0) {
    lines.push('No vulnerabilities found.')
    return lines.join('\n') + '\n'
  }

  lines.push('| Package | Severity | Range | Direct | Fix available | Advisories |', '| --- | --- | --- | --- | --- | --- |')
  for (const vulnerability of vulnerabilities) {
    lines.push('| ' + [
      vulnerability.name,
      vulnerability.severity,
      vulnerability.range,
      vulnerability.isDirect ? 'yes' : 'no',
      describeFix(vulnerability.fixAvailable),
      describeVia(vulnerability.via ?? [])
    ].map(escapeCell).join(' | ') + ' |')
  }

  return lines.join('\n') + '\n'
}

if (import.meta.url === `file://${process.argv[1]}`) {
  const [reportPath] = process.argv.slice(2)
  if (!reportPath) {
    console.error('Usage: node scripts/npm-audit-markdown.js <npm-audit-report.json>')
    process.exit(1)
  }
  process.stdout.write(toMarkdown(JSON.parse(fs.readFileSync(reportPath, 'utf8'))))
}
