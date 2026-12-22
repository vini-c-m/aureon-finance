import { describe, expect, it } from 'vitest'
import { readFileSync } from 'node:fs'
import path from 'node:path'

/** O renderer só apresenta o DTO de Receitas identificadas: nenhum cálculo de dinheiro. */
describe('guarda estática: Receitas identificadas no renderer', () => {
  it('os componentes não fazem parse numérico nem aritmética sobre valores', () => {
    for (const arquivo of ['ReceitasIdentificadas.tsx', 'ReceitasManuais.tsx']) {
    const fonte = readFileSync(path.resolve(process.cwd(), 'app/renderer/src/financeiro', arquivo), 'utf8')
    expect(fonte).not.toMatch(/parseFloat|parseInt|Number\(|\.reduce\(|toFixed|paraCentavos/)
    }
  })
})
