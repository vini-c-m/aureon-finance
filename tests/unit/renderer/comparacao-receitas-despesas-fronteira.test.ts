import { readFileSync } from 'node:fs'
import path from 'node:path'
import { describe, expect, it } from 'vitest'

/** Receitas × despesas: o renderer só APRESENTA o DTO — auditoria estática (contexto Node), como a das Despesas identificadas. */
const raiz = path.resolve(__dirname, '../../../app/renderer/src/financeiro')
const semComentarios = (t: string) => t.replace(/\/\*[\s\S]*?\*\//g, '').replace(/^\s*\/\/.*$/gm, '')

describe('renderer de Receitas × despesas — sem aritmética, parse nem regra financeira', () => {
  it('ComparacaoReceitasDespesas.tsx não subtrai, não faz parse e não conhece tipo econômico', () => {
    const fonte = semComentarios(readFileSync(path.join(raiz, 'ComparacaoReceitasDespesas.tsx'), 'utf-8'))
    expect(fonte).not.toMatch(/parseFloat|parseInt|Number\(|\.toFixed|Math\.|\.reduce\(|centavos/)
    expect(fonte).not.toMatch(/\.total\s*[-+*/]|[-+*/]\s*\w+\.total/)
    expect(fonte).not.toMatch(/TipoEconomico|origemTipo|lancamento-/)
    expect(fonte).not.toMatch(/sobrou|d[eé]ficit|super[aá]vit/i)
  })

  it('Financeiro.tsx só repassa o DTO da comparação ao componente', () => {
    const fonte = semComentarios(readFileSync(path.join(raiz, 'Financeiro.tsx'), 'utf-8'))
    const usos = fonte.match(/.*comparacaoReceitasDespesas.*/g) ?? []
    expect(usos).toHaveLength(1)
    expect(usos[0]).toMatch(/<ComparacaoReceitasDespesas comparacao=\{resumo\.comparacaoReceitasDespesas\} mascarar=\{mascarar\} \/>/)
  })
})
