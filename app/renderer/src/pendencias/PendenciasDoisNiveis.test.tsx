// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from 'vitest'
import { render, screen } from '@testing-library/react'
import { Pendencias } from './Pendencias'
import { comporDecisoes, NIVEL_DA_FONTE, type FonteDecisao } from '../home/useDecisoesPendentes'
import { HomeDecisoes } from '../home/HomeDecisoes'

/**
 * Pendências em dois níveis: "Precisa de você" (bloqueia o uso real) × "Para conferir quando quiser" (nunca bloqueia).
 * O selo da sidebar e o "precisam de você" da Home contam SÓ o primeiro nível; o segundo aparece como link discreto.
 */
const ITENS_VAZIO = { prontas: 0, necessitaDecisao: 0, grupos: [], itensProntos: [] }
const SANT_VAZIO = { estado: 'ok', filtroAtivo: false, santanderIndeterminado: false, grupos: [] }
const ITAU_VAZIO = { estado: 'ok', filtroAtivo: false, grupos: [], semResolucao: [], correspondenciasOcr: [], itauIndeterminado: false }
const C6_VAZIO = { estado: 'ok', pendentes: [], decisoesAtivas: [], documentos: [] }
const FONTES = { itens: ITENS_VAZIO as never, santander: SANT_VAZIO as never, itau: ITAU_VAZIO as never, c6: C6_VAZIO as never }
const REVISAO_UM = { estado: 'ok', documentos: [{ documentoFisicoId: 'a'.repeat(64), nomeArquivo: 'f.pdf', estadoDocumento: 'em-revisao', pendentes: 2, totalLinhas: 9 }] }

afterEach(() => localStorage.removeItem('aureon:ocultarValores'))

function configurar(revisaoSantander: unknown) {
  ;(window as unknown as { aureon: unknown }).aureon = {
    patrimonio: { documentosComCompetenciaPendente: vi.fn().mockResolvedValue([]) },
    pendencias: { resumo: vi.fn().mockResolvedValue(ITENS_VAZIO), aplicarDecisao: vi.fn() },
    vigenciaSantander: { pendencias: vi.fn().mockResolvedValue(SANT_VAZIO) },
    faturasItau: { pendencias: vi.fn().mockResolvedValue(ITAU_VAZIO) },
    faturaC6: { pendencias: vi.fn().mockResolvedValue(C6_VAZIO) },
    home: { resumo: vi.fn().mockResolvedValue({ movimentacoesSemFinalidade: 0 }) },
    revisaoSantander: { pendentes: vi.fn().mockResolvedValue(revisaoSantander), obter: vi.fn().mockResolvedValue(null) }
  }
}

describe('níveis das fontes', () => {
  it('conflito de versão, arquivo/leitura parada e mês ou data que o documento não prova PRECISAM de você', () => {
    const precisa: FonteDecisao[] = ['itens', 'btg', 'santander', 'itau', 'c6', 'ocr', 'ocrInterrompido', 'competencia']
    for (const f of precisa) expect(NIVEL_DA_FONTE[f]).toBe('precisa-de-voce')
  })

  it('linhas incertas, OCR classe B e qualificação de renda são "para conferir"', () => {
    const conferir: FonteDecisao[] = ['ocrConferir', 'revisaoSantander', 'rendaPendenteQualificacao']
    for (const f of conferir) expect(NIVEL_DA_FONTE[f]).toBe('para-conferir')
  })

  it('o total conta só o primeiro nível; o segundo vai em paraConferir e a lista guarda o nível de cada decisão', () => {
    const c = comporDecisoes({
      ...FONTES,
      c6: { estado: 'ok', pendentes: [{}], decisoesAtivas: [] } as never,
      revisaoSantander: REVISAO_UM as never,
      rendaPendenteQualificacao: { estado: 'ok', pendentes: [{}, {}] } as never
    })
    expect(c).toMatchObject({ total: 1, paraConferir: 3 })
    expect(c.decisoes.map((d) => [d.fonte, d.nivel])).toEqual([
      ['c6', 'precisa-de-voce'],
      ['revisaoSantander', 'para-conferir'],
      ['rendaPendenteQualificacao', 'para-conferir']
    ])
  })
})

describe('Home', () => {
  it('só o primeiro nível entra em "precisam de você"; o segundo é um link discreto e nunca desfaz o "tudo certo" das decisões', () => {
    const decisoes = comporDecisoes({ ...FONTES, revisaoSantander: REVISAO_UM as never })
    render(<HomeDecisoes decisoes={decisoes} aClassificar={null} onNavigate={vi.fn()} />)
    expect(screen.getByTestId('home-sem-pendencias')).toBeInTheDocument()
    expect(screen.queryByTestId('home-pendencias')).toBeNull()
    expect(screen.getByTestId('home-para-conferir')).toHaveTextContent('1 coisa para conferir quando quiser')
  })

  it('com decisão do primeiro nível, a lista mostra só ela', () => {
    const decisoes = comporDecisoes({ ...FONTES, c6: { estado: 'ok', pendentes: [{}], decisoesAtivas: [] } as never, revisaoSantander: REVISAO_UM as never })
    render(<HomeDecisoes decisoes={decisoes} aClassificar={null} onNavigate={vi.fn()} />)
    expect(screen.getByTestId('home-pendencias')).toHaveTextContent('1 decisão precisa de você')
    expect(screen.getByTestId('home-decisao-c6')).toBeInTheDocument()
    expect(screen.queryByTestId('home-decisao-revisaoSantander')).toBeNull()
    expect(screen.getByTestId('home-para-conferir')).toBeInTheDocument()
  })
})

describe('Pendências', () => {
  it('só linhas incertas: nenhuma decisão precisa de você; o segundo nível aparece com link no topo', async () => {
    configurar(REVISAO_UM)
    render(<Pendencias onNavigate={vi.fn()} />)
    expect(await screen.findByTestId('pendencias-cabecalho')).toHaveTextContent('Nenhuma decisão precisa de você agora')
    expect(screen.queryByTestId('pendencias-vazio')).toBeNull()
    expect(screen.getByTestId('pendencias-para-conferir-link')).toHaveTextContent('1 coisa para conferir quando quiser')
    expect(screen.getByTestId('pendencias-nivel-conferir')).toHaveTextContent('Para conferir quando quiser')
    expect(screen.getByTestId('pendencias-nivel-conferir').querySelector('[data-testid="pendencias-revisao-santander"]')).not.toBeNull()
  })
})
