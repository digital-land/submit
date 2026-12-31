import { describe, it, expect } from 'vitest'
import { toMarkdown } from '../../scripts/npm-audit-markdown.js'

const counts = { info: 0, low: 0, moderate: 0, high: 0, critical: 0, total: 0 }

describe('npm-audit-markdown', () => {
  it('reports a completed audit with no findings as clean', () => {
    expect(toMarkdown({ vulnerabilities: {}, metadata: { vulnerabilities: counts } })).toContain('No vulnerabilities found.')
  })

  it('lists findings', () => {
    const markdown = toMarkdown({
      vulnerabilities: {
        vite: { name: 'vite', severity: 'high', range: '<=6.4.3', isDirect: true, fixAvailable: true, via: ['esbuild'] }
      },
      metadata: { vulnerabilities: { ...counts, high: 1, total: 1 } }
    })
    expect(markdown).toContain('| vite | high | <=6.4.3 | yes | yes | via esbuild |')
    expect(markdown).not.toContain('No vulnerabilities found.')
  })

  it('throws when the audit endpoint returned an error', () => {
    expect(() => toMarkdown({ error: { code: 'ENOAUDIT', summary: 'Audit endpoint returned an error' } }))
      .toThrow('npm audit did not complete: ENOAUDIT: Audit endpoint returned an error')
  })

  it.each([
    ['an empty report', {}],
    ['missing counts', { vulnerabilities: {} }],
    ['missing vulnerabilities', { metadata: { vulnerabilities: counts } }]
  ])('throws for %s', (_, report) => {
    expect(() => toMarkdown(report)).toThrow('npm audit did not complete')
  })
})
