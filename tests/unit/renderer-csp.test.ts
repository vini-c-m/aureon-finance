import { readFileSync } from 'node:fs'
import path from 'node:path'
import { describe, expect, it } from 'vitest'

/**
 * CSP do renderer: a única permissão acrescentada é `img-src 'self' data:` — necessária para o recorte da revisão OCR
 * (data URL de PNG gerado localmente). Nenhuma outra diretiva é relaxada: sem 'unsafe-eval', sem http(s)/blob/wildcard, scripts só 'self'.
 */
describe('CSP do renderer', () => {
  const html = readFileSync(path.resolve(process.cwd(), 'app/renderer/index.html'), 'utf8')
  const csp = /http-equiv="Content-Security-Policy"\s+content="([^"]+)"/.exec(html)![1]!

  it('é exatamente a política mínima aprovada', () => {
    expect(csp).toBe("default-src 'self'; script-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data:")
  })

  it('só img-src admite data:, e nada de origem externa, eval ou wildcard', () => {
    const diretivas: Record<string, string[]> = Object.fromEntries(csp.split(';').map((d) => d.trim().split(/\s+/)).map(([nome, ...valores]) => [nome, valores]))
    expect(diretivas['img-src']).toEqual(["'self'", 'data:'])
    for (const [nome, valores] of Object.entries(diretivas)) {
      if (nome !== 'img-src') expect(valores, nome).not.toContain('data:')
      expect(valores.join(' '), nome).not.toMatch(/unsafe-eval|https?:|blob:|\*|ws:/)
    }
    expect(diretivas['script-src']).toEqual(["'self'"])
    expect(diretivas['connect-src']).toBeUndefined()
  })
})
