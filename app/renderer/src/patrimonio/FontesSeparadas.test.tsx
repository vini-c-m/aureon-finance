// @vitest-environment jsdom
import { describe, expect, it } from 'vitest'
import { render, screen } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { FontesSeparadas } from './FontesSeparadas'
import type { FonteResumoCarteiraIpc, ResumoCarteiraMensalIpc } from '../../../application/ipc-contract'

/**
 * Fontes separadas: cada fonte mostra SÓ o próprio total e a própria composição — nada é somado nem cruzado, e a
 * ausência de posição nunca vira R$ 0,00. Substitui os cartões de fonte do antigo "Resumo da Carteira" (mesmos contratos).
 */
const fonte = (origem: FonteResumoCarteiraIpc['origem'], extra: Partial<FonteResumoCarteiraIpc> = {}): FonteResumoCarteiraIpc => ({
  origem, temCobertura: false, totalDentroDaFonte: null, quantidadePosicoes: 0, quantidadeSemClassificacao: 0, ambiguidadeTemporal: false, composicaoPorCategoria: [], composicaoPorAtivo: [], ...extra
})
const BTG = fonte('BTG', {
  temCobertura: true, totalDentroDaFonte: '1000.00', quantidadePosicoes: 2, quantidadeSemClassificacao: 1,
  composicaoPorCategoria: [
    { categoria: 'Renda Variável', subcategoria: 'Ações Brasil', valor: '700.00', quantidade: 1, percentualDentroDaFonte: 70 },
    { categoria: null, subcategoria: null, valor: '300.00', quantidade: 1, percentualDentroDaFonte: 30 }
  ],
  composicaoPorAtivo: [
    { id: 1, ativo: 'AAAA3', codigoAtivo: 'AAAA3', categoria: 'Renda Variável', subcategoria: 'Ações Brasil', valor: '700.00', percentualDentroDaFonte: 70 },
    { id: 2, ativo: 'BBBB4', codigoAtivo: 'BBBB4', categoria: null, subcategoria: null, valor: '300.00', percentualDentroDaFonte: 30 }
  ]
})
const RESUMO: ResumoCarteiraMensalIpc = {
  periodo: { ano: 2026, mes: 3 }, visao: { tipo: 'consolidado' },
  fontes: [BTG, fonte('XP'), fonte('Ativos')],
  patrimonioTotal: { disponivel: false, motivo: 'consolidacao_pendente' }
}
const normal = (t: string) => t
const montar = (resumo = RESUMO, baseadoEmAtivos = false, mascarar: (t: string) => string = normal) =>
  render(<FontesSeparadas resumo={resumo} mascarar={mascarar} patrimonioBaseadoEmAtivos={baseadoEmAtivos} />)

describe('FontesSeparadas — fontes com escopos próprios, nunca somadas', () => {
  it('cada fonte mostra SÓ o próprio total; fonte sem posição declara a ausência (nunca R$ 0,00) e não há total combinado', () => {
    montar()
    expect(screen.getByTestId('resumo-carteira-fonte-BTG-total')).toHaveTextContent('1.000,00')
    expect(screen.getByTestId('resumo-carteira-fonte-XP-sem-cobertura')).toHaveTextContent('Sem posições confirmadas')
    expect(screen.getByTestId('resumo-carteira-fonte-Ativos-sem-cobertura')).toHaveTextContent('Sem posições confirmadas')
    expect(screen.getByTestId('resumo-carteira')).not.toHaveTextContent('R$ 0,00')
    expect(screen.queryByText(/patrimônio total/i)).not.toBeInTheDocument()
  })

  it('o módulo declara que estas fontes existem mas não fazem parte automaticamente do patrimônio informado', () => {
    montar()
    expect(screen.getByTestId('resumo-carteira-nota-fontes')).toHaveTextContent('não fazem parte automaticamente do patrimônio informado')
  })

  it('o papel de cada fonte é explícito: Ativos = base do patrimônio informado (só quando o contrato o autoriza); BTG/XP = fonte separada', () => {
    const { unmount } = montar(RESUMO, true)
    expect(screen.getByTestId('resumo-carteira-fonte-Ativos')).toHaveTextContent('Base do patrimônio informado')
    expect(screen.getByTestId('resumo-carteira-fonte-BTG')).toHaveTextContent('Fonte separada')
    expect(screen.getByTestId('resumo-carteira-fonte-XP')).toHaveTextContent('Fonte separada')
    unmount()
    montar(RESUMO, false)
    expect(screen.getByTestId('resumo-carteira-fonte-Ativos')).toHaveTextContent('Não consolidado')
  })

  it('composição dentro da fonte inclui "Sem classificação identificada" (nunca escondida), com o percentual canônico em uma casa decimal', () => {
    montar()
    const composicao = screen.getByTestId('resumo-carteira-fonte-BTG-composicao-categoria')
    expect(composicao).toHaveTextContent('Sem classificação identificada')
    expect(composicao).toHaveTextContent('30,0%')
    expect(composicao).toHaveTextContent('Renda Variável / Ações Brasil')
    expect(composicao).toHaveTextContent('70,0%')
    expect(screen.getByTestId('resumo-carteira-fonte-BTG')).toHaveTextContent('1 sem classificação identificada')
  })

  it('a composição por ativo só aparece depois de pedir ("Ver ativos desta fonte")', async () => {
    const user = userEvent.setup()
    montar()
    expect(screen.queryByTestId('resumo-carteira-fonte-BTG-ativos')).not.toBeInTheDocument()
    await user.click(screen.getByTestId('resumo-carteira-fonte-BTG-ver-detalhes'))
    const ativos = screen.getByTestId('resumo-carteira-fonte-BTG-ativos')
    expect(ativos).toHaveTextContent('AAAA3')
    expect(ativos).toHaveTextContent('70,0% desta fonte')
    expect(ativos).toHaveTextContent('BBBB4')
  })

  it('notas de cobertura temporal e de ambiguidade permanecem visíveis por fonte', () => {
    const ambiguo: ResumoCarteiraMensalIpc = { ...RESUMO, fontes: RESUMO.fontes.map((f) => (f.origem === 'Ativos' ? { ...f, temCobertura: true, totalDentroDaFonte: '500.00', ambiguidadeTemporal: true } : f)) }
    montar(ambiguo)
    expect(screen.getByTestId('resumo-carteira-fonte-BTG-nota-temporal')).toHaveTextContent('Fundos filtra pelo mês')
    expect(screen.getByTestId('resumo-carteira-fonte-Ativos-nota-temporal')).toHaveTextContent('aparece sempre')
    expect(screen.getByTestId('resumo-carteira-fonte-Ativos-ambiguidade-temporal')).toHaveTextContent('versões sobrepostas do documento')
  })

  it('valores ocultos: nenhum valor monetário no DOM; ativos e categorias mantêm só nome e percentual', async () => {
    const user = userEvent.setup()
    const { container } = montar(RESUMO, false, () => '••••••')
    await user.click(screen.getByTestId('resumo-carteira-fonte-BTG-ver-detalhes'))
    const html = container.innerHTML
    for (const v of ['1.000,00', '700,00', '300,00', '1000.00', '700.00', '300.00']) expect(html, `valor ${v} vazou`).not.toContain(v)
    expect(screen.getByTestId('resumo-carteira-fonte-BTG-total')).toHaveTextContent('••••••')
    expect(screen.getByTestId('resumo-carteira-fonte-BTG-ativos')).toHaveTextContent('AAAA3')
  })
})

describe('FontesSeparadas — sobreposição documental BTG', () => {
  const SOBREPOSTA = fonte('BTG', { temCobertura: true, totalDentroDaFonte: null, quantidadePosicoes: 2, sobreposicaoDocumental: true })
  const resumo = { ...RESUMO, fontes: [SOBREPOSTA, fonte('XP'), fonte('Ativos')] }

  it('mostra "Total indisponível" e a explicação, sem total, sem composição e sem percentual', () => {
    montar(resumo)
    expect(screen.getByTestId('resumo-carteira-fonte-BTG-total-indisponivel')).toHaveTextContent('Total indisponível')
    expect(screen.queryByTestId('resumo-carteira-fonte-BTG-total')).not.toBeInTheDocument()
    expect(screen.getByTestId('resumo-carteira-fonte-BTG-sobreposicao')).toHaveTextContent('não soma nem escolhe uma emissão')
    expect(screen.queryByText('Composição desta fonte')).not.toBeInTheDocument()
    expect(screen.getByTestId('resumo-carteira')).not.toHaveTextContent(/R\$ 0,00|%/)
  })

  it('a quantidade real de posições continua informada', () => {
    montar(resumo)
    expect(screen.getByTestId('resumo-carteira-fonte-BTG')).toHaveTextContent('2 posições')
  })
})

describe('FontesSeparadas — snapshots Ativos repetidos na mesma competência', () => {
  const REPETIDA = fonte('Ativos', { temCobertura: true, totalDentroDaFonte: null, quantidadePosicoes: 4, snapshotsRepetidos: true })
  it('não quebra com total nulo: mostra "Total indisponível" e a explicação, sem total nem composição', () => {
    montar({ ...RESUMO, fontes: [fonte('BTG'), fonte('XP'), REPETIDA] })
    expect(screen.getByTestId('resumo-carteira-fonte-Ativos-total-indisponivel')).toHaveTextContent('Total indisponível')
    expect(screen.queryByTestId('resumo-carteira-fonte-Ativos-total')).not.toBeInTheDocument()
    expect(screen.getByTestId('resumo-carteira-fonte-Ativos-snapshots-repetidos')).toHaveTextContent('não soma nem escolhe um deles')
    expect(screen.queryByText('Composição desta fonte')).not.toBeInTheDocument()
  })
})

describe('FontesSeparadas — barras da composição', () => {
  it('cada categoria ganha a barra do próprio percentual dentro da fonte; categoria negativa não ganha barra', () => {
    const negativa = fonte('BTG', {
      ...BTG,
      composicaoPorCategoria: [
        { categoria: 'Renda Variável', subcategoria: 'Ações Brasil', valor: '1200.00', quantidade: 1, percentualDentroDaFonte: 120 },
        { categoria: 'Renda Variável', subcategoria: 'Opções', valor: '-200.00', quantidade: 1, percentualDentroDaFonte: -20 }
      ]
    })
    montar({ ...RESUMO, fontes: [negativa, fonte('XP'), fonte('Ativos')] })
    const comp = screen.getByTestId('resumo-carteira-fonte-BTG-composicao-categoria')
    expect([...comp.querySelectorAll('.pat-fontes__barra > span')].map((s) => (s as HTMLElement).style.width)).toEqual(['100%'])
    expect(comp.querySelectorAll('.pat-fontes__barra--vazia')).toHaveLength(1)
  })
})
