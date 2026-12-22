import { readFileSync } from 'node:fs'
import path from 'node:path'
import { describe, expect, it } from 'vitest'

/**
 * Despesas identificadas: o renderer só APRESENTA valores calculados no backend. Auditoria estática do código-fonte, em
 * `tests/unit` (contexto Node) porque os componentes rodam sob `tsconfig.web.json`, sem tipos de Node. Os testes de
 * comportamento estão em `app/renderer/src/financeiro/DespesasIdentificadas.test.tsx`.
 */
const raiz = path.resolve(__dirname, '../../../app/renderer/src/financeiro')
const semComentarios = (t: string) => t.replace(/\/\*[\s\S]*?\*\//g, '').replace(/^\s*\/\/.*$/gm, '')

describe('renderer de Despesas identificadas — sem regra financeira, parse nem aritmética', () => {
  it('DespesasIdentificadas.tsx não faz parse, aritmética de dinheiro nem lida com centavos', () => {
    const fonte = semComentarios(readFileSync(path.join(raiz, 'DespesasIdentificadas.tsx'), 'utf-8'))
    expect(fonte).not.toMatch(/parseFloat|parseInt|Number\(|\.toFixed|Math\.|\.reduce\(|paraCentavos|centavos/)
    expect(fonte).not.toMatch(/\.total\s*[-+*/]|[-+*/]\s*\w+\.total/)
    // Não conhece regra de negócio: nenhum tipo econômico, origem de documento nem categoria.
    expect(fonte).not.toMatch(/TipoEconomico|origemTipo|lancamento-|\.categoria|categoria:/)
  })

  it('Financeiro.tsx só repassa `despesasIdentificadas` ao componente — nunca lê nem calcula sobre o bloco', () => {
    const fonte = semComentarios(readFileSync(path.join(raiz, 'Financeiro.tsx'), 'utf-8'))
    const usos = fonte.match(/.*despesasIdentificadas.*/g) ?? []
    expect(usos.length).toBeGreaterThan(0)
    // Só há dois usos legítimos: repassar o DTO (e a cobertura Itaú, acha — outro DTO pronto do backend
    // nunca calculado aqui) ao componente, e ler a CONTAGEM pronta do backend (`> 0`) para escolher o texto.
    for (const linha of usos) {
      expect(linha).toMatch(
        /<DespesasIdentificadas despesas=\{resumo\.despesasIdentificadas\} coberturaItauFatura=\{resumo\.coberturaItauFatura\} mascarar=\{mascarar\} \/>|resumo\.despesasIdentificadas\.cobertura\.comprasFaturaItauSemCompetencia > 0/
      )
    }
  })

  it('a UI nunca sugere saldo, comparação ou diferença entre despesas e receitas', () => {
    const fonte = semComentarios(readFileSync(path.join(raiz, 'DespesasIdentificadas.tsx'), 'utf-8'))
    expect(fonte).not.toMatch(/saldo|sobrou|d[eé]ficit|super[aá]vit/i)
  })
})
