import { describe, expect, it } from 'vitest'
import { readdirSync, readFileSync } from 'node:fs'
import path from 'node:path'

/**
 *  (P2 da auditoria pós-H1–H5): a pausa de repouso só pode atingir animações decorativas CONTÍNUAS. Este teste lê as folhas de estilo reais e exige que toda
 * animação `infinite` esteja classificada: pausável (em `repouso.css`) ou essencial (indicador de atividade, nunca pausado).
 */
const RAIZ = path.resolve(process.cwd(), 'app/renderer/src')
const arquivosCss = (dir: string): string[] =>
  readdirSync(dir, { withFileTypes: true }).flatMap((e) => (e.isDirectory() ? arquivosCss(path.join(dir, e.name)) : e.name.endsWith('.css') ? [path.join(dir, e.name)] : []))
const semComentarios = (css: string) => css.replace(/\/\*[\s\S]*?\*\//g, '')

/** Indicadores de atividade: continuam rodando mesmo em repouso. */
const ESSENCIAIS = ['.documento-estado__spinner', '.progresso-barra--indeterminada .progresso-barra__preenchimento']

const pausados = semComentarios(readFileSync(path.join(RAIZ, 'desempenho', 'repouso.css'), 'utf8'))

/** [seletor, declaração] de cada animação que se repete sem fim. */
function animacoesInfinitas(): Array<{ arquivo: string; seletor: string }> {
  const saida: Array<{ arquivo: string; seletor: string }> = []
  for (const arquivo of arquivosCss(RAIZ)) {
    const css = semComentarios(readFileSync(arquivo, 'utf8'))
    for (const m of css.matchAll(/([^{}]+)\{([^{}]*)\}/g)) {
      if (/animation(?:-iteration-count)?\s*:[^;]*\binfinite\b/.test(m[2]!)) saida.push({ arquivo: path.relative(RAIZ, arquivo), seletor: m[1]!.trim() })
    }
  }
  return saida
}

describe('repouso.css — escopo da pausa', () => {
  it('não usa seletor universal (nada de pausar o aplicativo inteiro)', () => {
    expect(pausados).not.toMatch(/html\[data-repouso='true'\]\s+\*/)
  })

  it('toda animação "infinite" está classificada como pausável OU essencial', () => {
    const todas = animacoesInfinitas()
    expect(todas.length).toBeGreaterThanOrEqual(5) // as duas faixas do marquee, o ticker, o radar, o spinner e a barra indeterminada
    for (const { arquivo, seletor } of todas) {
      const essencial = ESSENCIAIS.some((e) => seletor.includes(e))
      const alvo = /marquee/.test(seletor) ? '.marquee__trilho'
        : /hb-zz5/.test(seletor) ? '.hb-zz5-list'
          : /rdr-fundo/.test(seletor) ? '.rdr-fundo::after'
            : seletor === '.app-nav__placa' ? '.app-nav__placa'
              : seletor === '.gradient-text' ? '.gradient-text' : null
      const pausavel = alvo !== null && pausados.includes(alvo)
      expect(essencial !== pausavel, `${arquivo}: "${seletor}" precisa de exatamente uma classificação`).toBe(true)
    }
  })

  it('nenhum indicador de atividade aparece em repouso.css', () => {
    for (const e of ['documento-estado__spinner', 'progresso-barra']) expect(pausados).not.toContain(e)
  })
})
