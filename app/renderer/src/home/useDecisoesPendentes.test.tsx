// @vitest-environment jsdom
import { describe, expect, it, vi } from 'vitest'
import { render, renderHook, screen, waitFor } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { act } from '@testing-library/react'
import { avisarPendenciasMudaram, comporDecisoes, lerDecisoesPendentesCompartilhada, DOMINIO_DA_FONTE, useDecisoesPendentes, type FontesDecisao } from './useDecisoesPendentes'
import { HomeDecisoes } from './HomeDecisoes'

const fontes: FontesDecisao = {
  itens: { prontas: 0, necessitaDecisao: 0, grupos: [], itensProntos: [] },
  santander: { estado: 'ok', grupos: [], filtroAtivo: false, santanderIndeterminado: false },
  itau: { estado: 'ok', grupos: [], semResolucao: [], correspondenciasOcr: [], filtroAtivo: false, itauIndeterminado: false },
  c6: { estado: 'ok', pendentes: [], decisoesAtivas: [] }
}
const doc = { documentoFisicoId: 'doc-1', nomeArquivoOriginal: null, criadoEm: '' }

describe('5E — fatura Santander retida em revisão na composição compartilhada', () => {
  const pendente = { documentoFisicoId: 'a'.repeat(64), nomeArquivo: 'f.pdf', estadoDocumento: 'em-revisao' as const, pendentes: 3, totalLinhas: 10 }
  it('conta uma decisão por fatura retida e nunca declara "tudo certo" quando a fonte falha', () => {
    const com = comporDecisoes({ ...fontes, revisaoSantander: { estado: 'ok', documentos: [pendente] } })
    // Linhas incertas Santander são "para conferir" (o resto da fatura já entrou): não entram no total do selo.
    expect(com).toMatchObject({ total: 0, paraConferir: 1, incompleto: false })
    expect(com.decisoes[0]).toMatchObject({ fonte: 'revisaoSantander', quantidade: 1, nivel: 'para-conferir' })
    expect(com.decisoes[0]!.titulo).toContain('fatura Santander tem linhas incertas para conferir')
    expect(comporDecisoes({ ...fontes, revisaoSantander: { estado: 'ok', documentos: [] } })).toMatchObject({ total: 0, incompleto: false })
    expect(comporDecisoes({ ...fontes, revisaoSantander: { estado: 'erro' } })).toMatchObject({ total: 0, incompleto: true })
    expect(comporDecisoes({ ...fontes, revisaoSantander: 'erro' })).toMatchObject({ total: 0, incompleto: true })
    expect(comporDecisoes(fontes)).toMatchObject({ total: 0, incompleto: false }) // ambiente sem a fonte: nada a contar
  })
})

describe('Competências na composição compartilhada de decisões', () => {
  it('deduplica por documento e mantém as outras fontes', () => {
    const resumo = comporDecisoes({ ...fontes, itens: { ...fontes.itens as Exclude<FontesDecisao['itens'], 'erro'>, necessitaDecisao: 2 }, competencias: [doc, doc] })
    expect(resumo).toMatchObject({ total: 3, incompleto: false })
    expect(resumo.decisoes.find((d) => d.fonte === 'competencia')?.quantidade).toBe(1)
  })

  it('hook lê a fonte existente e relê ao trocar de tela; falha não vira ausência', async () => {
    const consultar = vi.fn().mockResolvedValue([doc])
    ;(window as unknown as { aureon: unknown }).aureon = {
      pendencias: { resumo: async () => fontes.itens }, vigenciaSantander: { pendencias: async () => fontes.santander },
      faturasItau: { pendencias: async () => fontes.itau }, faturaC6: { pendencias: async () => fontes.c6 },
      patrimonio: { documentosComCompetenciaPendente: consultar }
    }
    const { result, rerender } = renderHook(({ tela }) => useDecisoesPendentes(tela), { initialProps: { tela: 'home' } })
    await waitFor(() => expect(result.current).toMatchObject({ estado: 'pronto', total: 1, incompleto: false }))
    consultar.mockRejectedValue(new Error('falha'))
    rerender({ tela: 'patrimonio' })
    await waitFor(() => expect(result.current).toMatchObject({ total: 0, incompleto: true }))
    expect(consultar).toHaveBeenCalledTimes(2)
  })

  it('o selo relê na hora quando uma pendência muda (corrigir, adiar, excluir, resolver), sem trocar de tela', async () => {
    const consultar = vi.fn().mockResolvedValue([doc])
    ;(window as unknown as { aureon: unknown }).aureon = {
      pendencias: { resumo: async () => fontes.itens }, vigenciaSantander: { pendencias: async () => fontes.santander },
      faturasItau: { pendencias: async () => fontes.itau }, faturaC6: { pendencias: async () => fontes.c6 },
      patrimonio: { documentosComCompetenciaPendente: consultar }
    }
    const { result } = renderHook(() => useDecisoesPendentes('home'))
    await waitFor(() => expect(result.current).toMatchObject({ estado: 'pronto', total: 1 }))
    consultar.mockResolvedValue([]) // a pendência foi resolvida
    act(() => avisarPendenciasMudaram())
    await waitFor(() => expect(result.current.total).toBe(0))
    expect(consultar).toHaveBeenCalledTimes(2)
  })

  it('Home oferece navegação direta ao formulário de Patrimônio', async () => {
    const onNavigate = vi.fn()
    render(<HomeDecisoes decisoes={comporDecisoes({ ...fontes, competencias: [doc] })} aClassificar={null} onNavigate={onNavigate} />)
    await userEvent.setup().click(screen.getByRole('button', { name: 'Informar mês no Patrimônio' }))
    expect(onNavigate).toHaveBeenCalledWith('patrimonio')
  })

  it('falha na fonte de competências não produz Tudo certo na Home', () => {
    render(<HomeDecisoes decisoes={comporDecisoes({ ...fontes, competencias: 'erro' })} aClassificar={null} onNavigate={vi.fn()} />)
    expect(screen.getByTestId('home-decisoes-indeterminado')).toBeInTheDocument()
    expect(screen.queryByTestId('home-sem-pendencias')).not.toBeInTheDocument()
  })
})

describe('PIX/TED materiais sem finalidade em "precisa de você"', () => {
  const lote = (quantidade: number) => ({ estado: 'ok' as const, resumo: { total: 0, comCategoria: 0, soPeloTipo: 0, semFinalidade: 0, resolvidas: 0, pendentes: 20, foraDeGrupo: 0, metaResolvidas: 0, faltam: 0, decisoesEstimadas: 0, movimentosEmGrupos: 20, pixTedMateriais: { quantidade, valor: 'R$ 99.999,99' } }, grupos: [], lotes: [] })
  it('conta no selo (nível "precisa de você"), pertence a Despesas e só os materiais — o resto do lote continua fora do selo', () => {
    const r = comporDecisoes({ ...fontes, revisaoLote: lote(4) })
    expect(r).toMatchObject({ total: 4, paraConferir: 0, incompleto: false })
    expect(r.decisoes[0]).toMatchObject({ fonte: 'pixTedMaterial', quantidade: 4, nivel: 'precisa-de-voce' })
    expect(DOMINIO_DA_FONTE.pixTedMaterial).toBe('despesas')
    expect(r.decisoes[0]!.titulo).toBe('4 PIX/TED de R$ 5 mil ou mais sem finalidade')
  })
  it('zero não cria decisão; fonte ilegível nunca vira "nada pendente"', () => {
    expect(comporDecisoes({ ...fontes, revisaoLote: lote(0) })).toMatchObject({ total: 0, incompleto: false, decisoes: [] })
    expect(comporDecisoes({ ...fontes, revisaoLote: { estado: 'erro' } })).toMatchObject({ total: 0, incompleto: true })
    expect(comporDecisoes({ ...fontes, revisaoLote: 'erro' })).toMatchObject({ total: 0, incompleto: true })
  })
  it.each(['12345.67', 'R$ 12.345,67'])('o resumo compartilhado não expõe o total %s fora do detalhamento com privacidade', (valor) => {
    const revisaoLote = lote(4)
    revisaoLote.resumo.pixTedMateriais.valor = valor
    const decisoes = comporDecisoes({ ...fontes, revisaoLote })
    render(<HomeDecisoes decisoes={decisoes} aClassificar={null} onNavigate={vi.fn()} />)
    expect(screen.getByTestId('home-decisoes')).not.toHaveTextContent(valor)
    expect(decisoes.decisoes[0]!.detalhe).not.toContain(valor)
    expect(screen.getByTestId('home-decisoes')).toHaveTextContent('Os valores ficam no detalhamento.')
    expect(decisoes.total).toBe(4)
  })
})

describe('Leitura em voo compartilhada (sem cache)', () => {
  const instalar = () => {
    const resumo = vi.fn(async () => ({ prontas: 0, necessitaDecisao: 2, grupos: [], itensProntos: [] }))
    ;(window as unknown as { aureon: unknown }).aureon = { pendencias: { resumo } }
    return resumo
  }

  it('pedidos simultâneos (menu, tela e Radar) disparam UMA leitura e recebem o mesmo resultado', async () => {
    const resumo = instalar()
    const [a, b, c] = await Promise.all([lerDecisoesPendentesCompartilhada(), lerDecisoesPendentesCompartilhada(), lerDecisoesPendentesCompartilhada()])
    expect(resumo).toHaveBeenCalledTimes(1)
    expect(a).toBe(b)
    expect(b).toBe(c)
  })

  it('terminada a leitura, o próximo pedido relê (nada fica guardado)', async () => {
    const resumo = instalar()
    await lerDecisoesPendentesCompartilhada()
    await lerDecisoesPendentesCompartilhada()
    expect(resumo).toHaveBeenCalledTimes(2)
  })

  it('uma mudança avisada durante a leitura faz o pedido seguinte começar do zero', async () => {
    const resumo = instalar()
    const primeira = lerDecisoesPendentesCompartilhada()
    avisarPendenciasMudaram()
    const segunda = lerDecisoesPendentesCompartilhada()
    await Promise.all([primeira, segunda])
    expect(resumo).toHaveBeenCalledTimes(2)
    expect(segunda).not.toBe(primeira)
  })
})
