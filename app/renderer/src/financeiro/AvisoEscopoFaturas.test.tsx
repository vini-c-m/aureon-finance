// @vitest-environment jsdom
import { describe, expect, it, vi } from 'vitest'
import { render, screen, waitFor } from '@testing-library/react'
import { AvisoEscopoFaturas } from './AvisoEscopoFaturas'
import type { ResumoEscopoFaturasIpc } from '../../../application/ipc-contract'

/** Aviso informativo do escopo das faturas: só apresenta contagens do backend; erro de leitura nunca vira "tudo certo". */
function montar(resumo: () => Promise<ResumoEscopoFaturasIpc>) {
  ;(window as unknown as { aureon: unknown }).aureon = { faturasEscopo: { resumo: vi.fn(resumo) } }
  return render(<AvisoEscopoFaturas testId="aviso" />)
}
const ok = (p: Partial<Extract<ResumoEscopoFaturasIpc, { estado: 'ok' }>>): ResumoEscopoFaturasIpc => ({
  estado: 'ok',
  semEscopo: 0,
  bloqueados: 0,
  identidadeIndeterminada: 0,
  emConflito: 0,
  semDocumentoEscolhido: 0,
  documentosOcrConfirmados: 0,
  ocrForaDosTotais: 0,
  correspondenciasOcrPendentes: 0,
  requerAtencao: false,
  filtroItauAtivo: false,
  gruposSeguros: 0,
  gruposExcluidos: 0,
  coberturaGlobalConfirmada: true,
  falhaVerificacao: false,
  ...p
})

describe('AvisoEscopoFaturas', () => {
  it('faturas sem escopo ficam VISÍVEIS: contagem, causa e a declaração de que nada é filtrado', async () => {
    montar(async () => ok({ semEscopo: 3, requerAtencao: true }))
    const aviso = await screen.findByTestId('aviso')
    expect(aviso).toHaveAttribute('data-estado', 'atencao')
    expect(aviso).toHaveTextContent('3 sem cobertura registrada (importada antes desta verificação ou sem a chave da instalação)')
    expect(aviso).toHaveTextContent('nenhum filtro é aplicado e os números não mudam')
    expect(aviso).toHaveTextContent('uma fatura reemitida pode estar somada mais de uma vez')
  })

  it('lista cada situação com a sua contagem', async () => {
    montar(async () => ok({ semEscopo: 1, bloqueados: 2, identidadeIndeterminada: 3, emConflito: 4, semDocumentoEscolhido: 5, requerAtencao: true }))
    const aviso = await screen.findByTestId('aviso')
    for (const t of ['1 sem cobertura registrada', '2 com evidência ambígua', '3 sem identidade ou referência comprovadas', '4 em conflito de conteúdo', '5 equivalentes ou de conteúdo distinto, sem documento escolhido']) expect(aviso).toHaveTextContent(t)
  })

  it('nada a informar: não renderiza', async () => {
    const { container } = montar(async () => ok({}))
    await waitFor(() => expect(window.aureon.faturasEscopo.resumo).toHaveBeenCalled())
    await new Promise((r) => setTimeout(r, 0))
    expect(container).toBeEmptyDOMElement()
  })

  it('falha de leitura (resposta de erro ou IPC rejeitado): aparece como ERRO, nunca como tudo certo', async () => {
    const { unmount } = montar(async () => ({ estado: 'erro' }))
    expect(await screen.findByTestId('aviso')).toHaveAttribute('data-estado', 'erro')
    expect(screen.getByTestId('aviso')).toHaveTextContent('Isso não significa que esteja tudo certo')
    unmount()
    montar(async () => {
      throw new Error('falha')
    })
    expect(await screen.findByTestId('aviso')).toHaveAttribute('data-estado', 'erro')
  })

  it('ambiente sem a API: não renderiza nada', async () => {
    ;(window as unknown as { aureon: unknown }).aureon = {}
    const { container } = render(<AvisoEscopoFaturas testId="aviso" />)
    await new Promise((r) => setTimeout(r, 0))
    expect(container).toBeEmptyDOMElement()
  })

  it('filtro Itaú ATIVO com cobertura confirmada e sem grupo excluído: não renderiza (nada a informar)', async () => {
    const { container } = montar(async () => ok({ filtroItauAtivo: true, coberturaGlobalConfirmada: true, gruposSeguros: 2, gruposExcluidos: 0 }))
    await waitFor(() => expect(window.aureon.faturasEscopo.resumo).toHaveBeenCalled())
    await new Promise((r) => setTimeout(r, 0))
    expect(container).toBeEmptyDOMElement()
  })

  it('filtro Itaú ATIVO com grupo excluído: o TEXTO declara quantos grupos foram excluídos e quantos ficaram seguros', async () => {
    montar(async () => ok({ filtroItauAtivo: true, coberturaGlobalConfirmada: true, gruposSeguros: 1, gruposExcluidos: 2, requerAtencao: true }))
    const aviso = await screen.findByTestId('aviso')
    expect(aviso).toHaveAttribute('data-estado', 'atencao')
    expect(aviso).toHaveTextContent('Filtro de versão em uso Itaú ATIVO')
    expect(aviso).toHaveTextContent('2 grupo(s) de fatura Itaú excluído(s) dos totais por falta de escolha aplicável (1 grupo(s) seguro(s))')
  })

  it('cobertura NÃO confirmada (documento sem escopo em qualquer lugar do Itaú): o TEXTO declara totais parciais MESMO com todo grupo conhecido seguro', async () => {
    montar(async () => ok({ filtroItauAtivo: true, semEscopo: 1, coberturaGlobalConfirmada: false, gruposSeguros: 1, gruposExcluidos: 0, requerAtencao: true }))
    const aviso = await screen.findByTestId('aviso')
    expect(aviso).toHaveTextContent('Filtro de versão em uso Itaú ATIVO')
    expect(aviso).toHaveTextContent('Os totais de faturas Itaú são PARCIAIS')
    expect(aviso).toHaveTextContent('mesmo os grupos abaixo não têm cobertura confirmada')
    // Nunca "tudo certo" quando a cobertura não está confirmada.
    expect(aviso).not.toHaveTextContent('tudo certo')
  })

  it('falha ao verificar a vigência Itaú: o TEXTO declara que TODAS as compras Itaú foram excluídas, nunca "tudo certo"', async () => {
    montar(async () => ok({ filtroItauAtivo: true, falhaVerificacao: true, coberturaGlobalConfirmada: false, requerAtencao: true }))
    const aviso = await screen.findByTestId('aviso')
    expect(aviso).toHaveAttribute('data-estado', 'falha-verificacao')
    expect(aviso).toHaveTextContent('Não foi possível verificar a versão em uso das faturas Itaú')
    expect(aviso).toHaveTextContent('Todas as compras Itaú foram excluídas dos totais')
  })

  it('fatura lida por OCR e confirmada: nota própria declara que está incluída — sem alarme quando não há pendência', async () => {
    montar(async () => ok({ filtroItauAtivo: true, documentosOcrConfirmados: 1, gruposSeguros: 1 }))
    const nota = await screen.findByTestId('aviso-ocr')
    expect(nota).toHaveTextContent('confirmou pela leitura assistida estão incluídas nos totais')
    expect(nota).not.toHaveTextContent('foi somada de novo')
    expect(screen.queryByTestId('aviso')).toBeNull()
  })

  it('Leitura assistida que corresponde a outra fatura do mesmo vencimento declara que NÃO foi somada de novo e que nada foi apagado', async () => {
    montar(async () => ok({ filtroItauAtivo: true, documentosOcrConfirmados: 0, ocrForaDosTotais: 1, gruposSeguros: 1 }))
    const nota = await screen.findByTestId('aviso-ocr')
    expect(nota).toHaveTextContent('1 leitura assistida corresponde a outra fatura do mesmo vencimento e não foi somada de novo (nada foi apagado)')
    expect(screen.queryByTestId('aviso')).toBeNull()
  })

  it('Correspondência sem prova vira alerta — ambas continuam somadas até a decisão em Pendências', async () => {
    montar(async () => ok({ filtroItauAtivo: true, documentosOcrConfirmados: 1, correspondenciasOcrPendentes: 1, requerAtencao: true, gruposSeguros: 1 }))
    const aviso = await screen.findByTestId('aviso')
    expect(aviso).toHaveTextContent('sem prova — ambas continuam somadas até você decidir em Pendências')
  })

  it('nota OCR convive com o aviso de atenção; em falha de verificação não afirma que há compras incluídas', async () => {
    const { unmount } = montar(async () => ok({ filtroItauAtivo: true, semEscopo: 1, coberturaGlobalConfirmada: false, requerAtencao: true, documentosOcrConfirmados: 2 }))
    expect(await screen.findByTestId('aviso')).toHaveAttribute('data-estado', 'atencao')
    expect(screen.getByTestId('aviso-ocr')).toBeInTheDocument()
    unmount()
    montar(async () => ok({ filtroItauAtivo: true, falhaVerificacao: true, coberturaGlobalConfirmada: false, requerAtencao: true, documentosOcrConfirmados: 2 }))
    expect(await screen.findByTestId('aviso')).toHaveAttribute('data-estado', 'falha-verificacao')
    expect(screen.queryByTestId('aviso-ocr')).toBeNull()
  })

  it('sem fatura OCR confirmada não há nota OCR', async () => {
    montar(async () => ok({ semEscopo: 1, requerAtencao: true }))
    await screen.findByTestId('aviso')
    expect(screen.queryByTestId('aviso-ocr')).toBeNull()
  })
})
