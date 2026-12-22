// @vitest-environment jsdom
import { describe, expect, it } from 'vitest'
import { render, screen } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { PatrimonioInformado } from './PatrimonioInformado'
import type { FonteResumoCarteiraIpc, ResumoCarteiraMensalIpc } from '../../../application/ipc-contract'

/**
 * Patrimônio informado.: o patrimônio principal é EXATAMENTE o total da
 * fonte "Ativos" (`patrimonioTotal`), sem data-base mensal e sem somar BTG/XP; a composição é a de `fontes[Ativos]`, com o
 * percentual canônico do backend (nunca recalculado).
 */
const fonte = (origem: FonteResumoCarteiraIpc['origem'], extra: Partial<FonteResumoCarteiraIpc> = {}): FonteResumoCarteiraIpc => ({
  origem, temCobertura: false, totalDentroDaFonte: null, quantidadePosicoes: 0, quantidadeSemClassificacao: 0, ambiguidadeTemporal: false, composicaoPorCategoria: [], composicaoPorAtivo: [], ...extra
})
const ATIVOS = fonte('Ativos', {
  temCobertura: true, totalDentroDaFonte: '2000.00', quantidadePosicoes: 4, quantidadeSemClassificacao: 1,
  composicaoPorCategoria: [
    { categoria: 'Renda Fixa', subcategoria: 'Pós-fixado', valor: '1200.00', quantidade: 2, percentualDentroDaFonte: 60 },
    { categoria: 'Renda Variável', subcategoria: 'Ações Brasil', valor: '800.00', quantidade: 1, percentualDentroDaFonte: 40 },
    { categoria: null, subcategoria: null, valor: '0.01', quantidade: 1, percentualDentroDaFonte: 0.0005 }
  ]
})
const RESUMO: ResumoCarteiraMensalIpc = {
  periodo: { ano: 2026, mes: 3 }, visao: { tipo: 'consolidado' },
  fontes: [fonte('BTG', { temCobertura: true, totalDentroDaFonte: '9000.00', quantidadePosicoes: 3 }), fonte('XP'), ATIVOS],
  patrimonioTotal: { disponivel: true, total: '2000.00', baseadoEm: 'Ativos', competenciaMensal: false }
}
const normal = (t: string) => t
const oculto = () => '••••••'
const montar = (resumo: ResumoCarteiraMensalIpc | null, estado: 'dados' | 'carregando' | 'erro' | 'sem-periodo' = 'dados', mascarar: (t: string) => string = normal, visaoTitular: string | null = null) =>
  render(<PatrimonioInformado estado={estado} resumo={resumo} mascarar={mascarar} visaoTitular={visaoTitular} periodoRotulo="Março de 2026" semPosicoes={false} />)

describe('PatrimonioInformado — o patrimônio que o contrato autoriza, com origem clara', () => {
  it('mostra SÓ o total da fonte Ativos (nunca BTG/XP somados), a origem curta e a quantidade de posições', () => {
    montar(RESUMO)
    expect(screen.getByTestId('resumo-carteira-patrimonio-total-valor')).toHaveTextContent('R$ 2.000,00')
    expect(screen.getByTestId('patrimonio-principal-origem')).toHaveTextContent('Informado pela fonte Ativos · 4 posições')
    expect(document.body.textContent).not.toContain('11.000,00') // 2.000 + 9.000: soma que o domínio não autoriza
    expect(screen.queryByText(/patrimônio total/i)).not.toBeInTheDocument()
    expect(screen.queryByTestId('resumo-carteira-nota-consolidacao')).not.toBeInTheDocument()
  })

  it('o que muda a interpretação do número fica VISÍVEL em frase curta: sem data-base mensal e cobertura por titular não verificável', () => {
    montar(RESUMO)
    expect(screen.getByTestId('resumo-carteira-patrimonio-total-nota')).toHaveTextContent(/não necessariamente do mês selecionado/i)
    expect(screen.getByTestId('resumo-carteira-patrimonio-total-cobertura-nao-verificada')).toHaveTextContent(/não é verificável/i)
    // o detalhe completo fica no disclosure (presente no DOM, recolhido)
    const como = screen.getByTestId('patrimonio-como-composto')
    expect(como).not.toHaveAttribute('open')
    expect(como).toHaveTextContent('BTG Ações já está incluído')
    expect(como).toHaveTextContent('nunca somadas')
  })

  it('composição = Ativos, com o percentual CANÔNICO do backend (uma casa decimal), nunca recalculado', () => {
    const { container } = montar(RESUMO)
    const comp = screen.getByTestId('patrimonio-composicao')
    expect(screen.getByTestId('patrimonio-composicao-item-Renda Fixa · Pós-fixado')).toHaveTextContent('60,0%')
    expect(screen.getByTestId('patrimonio-composicao-item-Renda Variável · Ações Brasil')).toHaveTextContent('40,0%')
    expect(screen.getByTestId('patrimonio-composicao-item-Sem classificação identificada')).toHaveTextContent('0,0%') // 0.0005 recebido, não "normalizado"
    expect(container.querySelectorAll('.donut__fatia')).toHaveLength(3)
    expect(comp).toHaveTextContent('fonte Ativos')
    // "Sem classificação identificada" fica por último, em tom neutro
    const nomes = [...screen.getByTestId('patrimonio-composicao-legenda').querySelectorAll('.donut__nome')].map((n) => n.textContent)
    expect(nomes[nomes.length - 1]).toBe('Sem classificação identificada')
  })

  it('categoria NEGATIVA não vira arco: fica na legenda, "fora do gráfico", com nota; e o percentual >100% é explicado, não normalizado', () => {
    const resumo: ResumoCarteiraMensalIpc = {
      ...RESUMO,
      fontes: RESUMO.fontes.map((f) =>
        f.origem === 'Ativos'
          ? { ...f, totalDentroDaFonte: '31864.84', composicaoPorCategoria: [
              { categoria: null, subcategoria: null, valor: '32029.47', quantidade: 3, percentualDentroDaFonte: 100.5178 },
              { categoria: 'Renda Variável', subcategoria: 'Opções', valor: '-165.00', quantidade: 1, percentualDentroDaFonte: -0.5178 }
            ] }
          : f
      ),
      patrimonioTotal: { disponivel: true, total: '31864.84', baseadoEm: 'Ativos', competenciaMensal: false }
    }
    const { container } = montar(resumo)
    expect(container.querySelectorAll('.donut__fatia')).toHaveLength(1)
    const neg = screen.getByTestId('patrimonio-composicao-item-Renda Variável · Opções')
    expect(neg).toHaveTextContent('fora do gráfico')
    expect(neg).toHaveTextContent('-0,5%')
    expect(neg).toHaveAccessibleName(/fora do gráfico proporcional/)
    expect(screen.getByTestId('patrimonio-composicao-item-Sem classificação identificada')).toHaveTextContent('100,5%')
    expect(screen.getByTestId('patrimonio-composicao-nota-negativas')).toHaveTextContent('Renda Variável · Opções tem saldo líquido negativo')
    expect(screen.getByTestId('patrimonio-composicao-nota-percentual')).toHaveTextContent('pode passar de 100%')
  })

  it('muitas categorias e nomes longos: todas listadas, nome completo acessível', () => {
    const longo = 'Fundos de Investimento Multimercado Estruturado de Crédito Privado Internacional'
    const cats = Array.from({ length: 9 }, (_, i) => ({ categoria: i === 8 ? longo : `Cat ${i + 1}`, subcategoria: null, valor: String(1000 - i * 10), quantidade: 1, percentualDentroDaFonte: 100 / 9 }))
    const resumo = { ...RESUMO, fontes: RESUMO.fontes.map((f) => (f.origem === 'Ativos' ? { ...f, composicaoPorCategoria: cats } : f)) }
    const { container } = montar(resumo)
    expect(container.querySelectorAll('.donut__fatia')).toHaveLength(9)
    expect(screen.getByTestId(`patrimonio-composicao-item-${longo}`).querySelector('.donut__nome')).toHaveAttribute('title', longo)
  })

  it('consolidação pendente: nenhum valor, nenhuma composição; cada motivo tem o seu texto (nunca a nota genérica sem contexto)', () => {
    const ambiguo: ResumoCarteiraMensalIpc = { ...RESUMO, patrimonioTotal: { disponivel: false, motivo: 'multiplos_snapshots_ativos_sem_data' } }
    const { unmount } = montar(ambiguo)
    expect(screen.getByTestId('resumo-carteira-nota-consolidacao')).toHaveTextContent('Consolidação pendente')
    expect(screen.getByTestId('resumo-carteira-nota-consolidacao')).toHaveTextContent(/mais de um documento/i)
    expect(screen.queryByTestId('resumo-carteira-patrimonio-total')).not.toBeInTheDocument()
    expect(screen.queryByTestId('patrimonio-composicao')).not.toBeInTheDocument()
    unmount()
    montar({ ...RESUMO, patrimonioTotal: { disponivel: false, motivo: 'sem_titularidade_comprovada_nesta_visao' } }, 'dados', normal, 'Titular A')
    expect(screen.getByTestId('resumo-carteira-nota-consolidacao')).toHaveTextContent('veja o total na visão Todos os titulares')
    expect(screen.getByTestId('patrimonio-principal')).toHaveTextContent('Patrimônio informado · Titular A')
  })

  it('sem período declarado: indisponível por ausência de data de referência — nunca R$ 0,00 e nunca "sem patrimônio"', () => {
    montar(null, 'sem-periodo')
    expect(screen.getByTestId('resumo-carteira-vazio')).toHaveTextContent('Indisponível')
    expect(screen.getByTestId('resumo-carteira-vazio')).toHaveTextContent('Isso não significa ausência de patrimônio')
    expect(document.body.textContent).not.toMatch(/R\$\s?0,00/)
  })

  it('carregando e erro são estados próprios; erro nunca vira "sem patrimônio"', () => {
    const { unmount } = montar(null, 'carregando')
    expect(screen.getByTestId('patrimonio-principal-carregando')).toBeInTheDocument()
    unmount()
    montar(null, 'erro')
    expect(screen.getByTestId('resumo-carteira-erro')).toHaveTextContent('Isso não significa ausência de patrimônio')
  })

  it('valores ocultos: nenhum valor monetário no DOM (total, centro, legenda, aria-label, title); nomes e percentuais permanecem', async () => {
    const { container } = montar(RESUMO, 'dados', oculto)
    await userEvent.hover(screen.getByTestId('patrimonio-composicao-item-Renda Fixa · Pós-fixado'))
    const html = container.innerHTML
    for (const v of ['2.000,00', '1.200,00', '800,00', '2000.00', '1200.00', '800.00']) expect(html, `valor ${v} vazou`).not.toContain(v)
    expect(screen.getByTestId('resumo-carteira-patrimonio-total-valor')).toHaveTextContent('••••••')
    expect(screen.getByTestId('patrimonio-composicao-item-Renda Fixa · Pós-fixado').getAttribute('aria-label')).toMatch(/60,0%/)
    expect(screen.getByTestId('patrimonio-composicao-item-Renda Fixa · Pós-fixado').getAttribute('aria-label')).not.toMatch(/R\$/)
  })

  it('não existe nenhuma "evolução" patrimonial (sem contrato temporal seguro para o total da fonte Ativos)', () => {
    montar(RESUMO)
    expect(screen.queryByText(/evolução/i)).not.toBeInTheDocument()
  })
})

describe('PatrimonioInformado — Ver detalhes (Resumo da Carteira)', () => {
  it('abre a composição por categoria com os valores e percentuais do backend, sem recalcular', async () => {
    montar(RESUMO)
    expect(screen.queryByTestId('resumo-carteira-detalhes-tabela')).not.toBeInTheDocument()
    await userEvent.click(screen.getByRole('button', { name: 'Ver detalhes' }))
    const tabela = screen.getByTestId('resumo-carteira-detalhes-tabela')
    expect(tabela).toHaveTextContent('Renda Fixa · Pós-fixado')
    expect(tabela).toHaveTextContent('R$ 1.200,00')
    expect(tabela).toHaveTextContent('60,0%')
    expect(tabela).toHaveTextContent('Sem classificação identificada')
  })

  it('respeita a privacidade: valores ocultos também na tabela de detalhes', async () => {
    montar(RESUMO, 'dados', oculto)
    await userEvent.click(screen.getByRole('button', { name: 'Ver detalhes' }))
    expect(screen.getByTestId('resumo-carteira-detalhes-tabela')).not.toHaveTextContent('1.200,00')
  })
})

describe('A nota diz a verdade sobre o mês e o titular quando o mês foi identificado', () => {
  const comReferencia = (referencia: NonNullable<Extract<ResumoCarteiraMensalIpc['patrimonioTotal'], { disponivel: true }>['referencia']>): ResumoCarteiraMensalIpc => ({
    ...RESUMO, patrimonioTotal: { disponivel: true, total: '2000.00', baseadoEm: 'Ativos', competenciaMensal: false, referencia }
  })

  it('mês identificado pelo XP: afirma a posição do mês e os titulares; NÃO diz "não necessariamente do mês" nem "formato sem data"', () => {
    montar(comReferencia({ tipo: 'mes-do-documento', periodo: { ano: 2026, mes: 3 }, origem: 'identificada-pelo-xp', titulares: ['Titular A', 'Titular B'] }))
    const nota = screen.getByTestId('resumo-carteira-patrimonio-total-nota')
    expect(nota).toHaveTextContent('Posição de março de 2026')
    expect(nota).toHaveTextContent('mês identificado pela posição XP do mesmo titular')
    expect(nota.textContent).not.toMatch(/não necessariamente do mês|não tem data de referência/i)
    const titulares = screen.getByTestId('resumo-carteira-patrimonio-total-cobertura-nao-verificada')
    expect(titulares).toHaveTextContent('Titulares neste total: Titular A e Titular B')
    expect(titulares).toHaveTextContent('titular sem arquivo Ativos no mês não aparece aqui')
    expect(titulares.textContent).not.toMatch(/não é verificável/i)
  })
  it('mês declarado pela pessoa ou misto: a origem aparece com a redação certa', () => {
    montar(comReferencia({ tipo: 'mes-do-documento', periodo: { ano: 2026, mes: 3 }, origem: 'declarada-por-voce', titulares: ['Titular A'] }))
    expect(screen.getByTestId('resumo-carteira-patrimonio-total-nota')).toHaveTextContent('mês informado por você')
  })
  it('referência "sem-data": mantém o texto histórico (verdadeiro nesse caso)', () => {
    montar(comReferencia({ tipo: 'sem-data' }))
    expect(screen.getByTestId('resumo-carteira-patrimonio-total-nota')).toHaveTextContent(/não necessariamente do mês selecionado/i)
    expect(screen.getByTestId('resumo-carteira-patrimonio-total-cobertura-nao-verificada')).toHaveTextContent(/não é verificável/i)
  })
  it('o valor e a composição não mudam com a referência', () => {
    montar(comReferencia({ tipo: 'mes-do-documento', periodo: { ano: 2026, mes: 3 }, origem: 'identificada-pelo-xp', titulares: ['Titular A'] }))
    expect(screen.getByTestId('resumo-carteira-patrimonio-total-valor')).toHaveTextContent('R$ 2.000,00')
    expect(screen.getByTestId('patrimonio-principal-origem')).toHaveTextContent('Informado pela fonte Ativos · 4 posições')
  })
})
