// @vitest-environment jsdom
import { describe, expect, it, vi } from 'vitest'
import { fireEvent, render, screen, waitFor } from '@testing-library/react'
import { RevisaoLoteCategorizacao, RevisaoPixTedMaterial } from './RevisaoLoteCategorizacao'
import type { GrupoRevisaoLoteIpc, PreviaLoteIpc, ResultadoLoteIpc, RevisaoLoteIpc } from '../../../application/ipc-contract'

/** Revisão em lote: o backend decide grupos, prévia e validade; a tela só apresenta, exige prévia + confirmação e devolve a impressão do estado visto. */
const grupo = (p: Partial<GrupoRevisaoLoteIpc> = {}): GrupoRevisaoLoteIpc => ({
  ref: 'g000000000001',
  instituicao: 'Conta Santander',
  sentido: 'saida',
  rotulo: 'LOJA TESTE',
  quantidade: 3,
  totalValor: '150.00',
  possivelmenteTruncado: false,
  creditoContaSalario: false,
  seguro: true,
  ensina: null,
  membros: [
    { ref: 'm1', data: '2026-03-01', valor: '50.00', excecao: false },
    { ref: 'm2', data: '2026-03-02', valor: '50.00', excecao: false },
    { ref: 'm3', data: '2026-03-03', valor: '50.00', excecao: false }
  ],
  sugestao: null,
  impressao: 'a'.repeat(32),
  ...p
})
const ok = (grupos: GrupoRevisaoLoteIpc[], extra: Partial<Extract<RevisaoLoteIpc, { estado: 'ok' }>> = {}): RevisaoLoteIpc => ({
  estado: 'ok',
  resumo: { total: 10, comCategoria: 2, soPeloTipo: 0, resolvidas: 3, pendentes: 7, foraDeGrupo: 0, metaResolvidas: 8, faltam: 5, decisoesEstimadas: 2, movimentosEmGrupos: 7 },
  grupos,
  lotes: [],
  ...extra
})
const previaOk = (p: Partial<Extract<PreviaLoteIpc, { resultado: 'ok' }>> = {}): PreviaLoteIpc => ({
  resultado: 'ok',
  quantidade: 3,
  totalValor: '150.00',
  mudaFluxo: false,
  entradasAntes: '0.00',
  saidasAntes: '150.00',
  entradasDepois: '0.00',
  saidasDepois: '150.00',
  resolvidasDepois: 6,
  total: 10,
  ensinaDepois: null,
  ...p
})

function montar(obter: () => Promise<RevisaoLoteIpc>, extras: Partial<{ previa: (i: unknown) => Promise<PreviaLoteIpc>; aplicar: (i: unknown) => Promise<ResultadoLoteIpc>; desfazer: (i: unknown) => Promise<ResultadoLoteIpc> }> = {}) {
  const api = {
    obter: vi.fn(obter),
    previa: vi.fn(extras.previa ?? (async () => previaOk())),
    aplicar: vi.fn(extras.aplicar ?? (async () => ({ resultado: 'aplicado', loteRef: 'l1', aplicados: 3 }) as ResultadoLoteIpc)),
    desfazer: vi.fn(extras.desfazer ?? (async () => ({ resultado: 'revertido', revertidos: 3, naoRevertidos: 0 }) as ResultadoLoteIpc))
  }
  ;(window as unknown as { aureon: unknown }).aureon = {
    revisaoLote: api,
    taxonomia: { listar: async () => [{ categoria: 'Casa', subcategoria: 'Reforma' }, { categoria: 'Casa', subcategoria: 'Limpeza' }, { categoria: 'Lazer', subcategoria: 'Cinema' }] }
  }
  render(<RevisaoLoteCategorizacao />)
  return api
}

describe('RevisaoLoteCategorizacao', () => {
  it('mostra a meta separando cobertura total e movimentos com finalidade identificada, sem declarar a meta atingida, e a estimativa de decisões', async () => {
    montar(async () => ok([grupo()]))
    expect(await screen.findByTestId('revisao-lote-resolvidas')).toHaveTextContent('3 de 10 movimentos resolvidos (30,0%)')
    const meta = screen.getByTestId('revisao-lote-meta')
    expect(meta).toHaveTextContent('com finalidade identificada: 2 (20,0%)')
    expect(screen.queryByTestId('revisao-lote-so-tipo')).toBeNull() // sem movimentos classificados só pelo tipo, nada a declarar
    expect(meta).toHaveTextContent('faltam 5 movimentos')
    expect(meta).toHaveTextContent('cerca de 2 decisões')
    expect(meta).not.toHaveTextContent('atingida')
  })

  it('declara à parte os movimentos classificados só pelo tipo (PIX, TED ou boleto): visíveis, mas com finalidade ainda desconhecida', async () => {
    montar(async () => ({ estado: 'ok', resumo: { total: 10, comCategoria: 2, soPeloTipo: 4, resolvidas: 3, pendentes: 7, foraDeGrupo: 0, metaResolvidas: 8, faltam: 5, decisoesEstimadas: 2, movimentosEmGrupos: 7 }, grupos: [grupo()], lotes: [] }))
    expect(await screen.findByTestId('revisao-lote-so-tipo')).toHaveTextContent('só pelo tipo de movimentação (PIX, TED ou boleto, finalidade ainda desconhecida): 4')
  })

  it('explica em linguagem simples que o grupo é de movimentos idênticos, que nada é sobrescrito, que desfaz e que não cria regra', async () => {
    montar(async () => ok([grupo()]))
    const t = await screen.findByTestId('revisao-lote-explicacao')
    for (const frase of ['idênticos', 'nada que você já decidiu é sobrescrito', 'pode ser desfeito', 'não cria regra automática']) expect(t).toHaveTextContent(frase)
  })

  it('erro de leitura aparece como erro (nunca "nada a revisar") e oferece tentar de novo', async () => {
    montar(async () => ({ estado: 'erro' }))
    expect(await screen.findByTestId('revisao-lote-erro')).toHaveTextContent('Isso não significa que não haja nada a revisar')
  })

  it('sem grupos nem lotes: não renderiza', async () => {
    const { container } = (() => {
      const api = montar(async () => ok([]))
      return { container: api }
    })()
    await waitFor(() => expect(container.obter).toHaveBeenCalled())
    await new Promise((r) => setTimeout(r, 0))
    expect(screen.queryByTestId('revisao-lote')).toBeNull()
  })

  it('exige prévia e confirmação: escolher categoria → ver prévia (nada gravado) → confirmar envia a impressão do estado visto e a chave', async () => {
    const api = montar(async () => ok([grupo()]))
    fireEvent.click(await screen.findByTestId('lote-grupo-g000000000001-decidir'))
    const previa = screen.getByTestId('lote-grupo-g000000000001-previa')
    expect(previa).toBeDisabled()
    fireEvent.change(screen.getByTestId('lote-grupo-g000000000001-categoria'), { target: { value: 'Casa' } })
    fireEvent.change(screen.getByTestId('lote-grupo-g000000000001-subcategoria'), { target: { value: 'Reforma' } })
    expect(previa).toBeEnabled()
    fireEvent.click(previa)
    expect(await screen.findByTestId('lote-grupo-g000000000001-confirmacao')).toHaveTextContent('Casa · Reforma')
    expect(screen.getByTestId('lote-grupo-g000000000001-fluxo')).toHaveTextContent('Entradas, Saídas e Resultado não mudam')
    expect(api.aplicar).not.toHaveBeenCalled()
    expect(api.previa).toHaveBeenCalledWith({ grupoRef: 'g000000000001', impressao: 'a'.repeat(32), alvo: { categoria: 'Casa', subcategoria: 'Reforma', tipoEconomico: null }, excluirMembros: [], lembrar: false })
    fireEvent.click(screen.getByTestId('lote-grupo-g000000000001-confirmar'))
    await waitFor(() => expect(api.aplicar).toHaveBeenCalledTimes(1))
    expect(api.aplicar.mock.calls[0]![0]).toMatchObject({ grupoRef: 'g000000000001', impressao: 'a'.repeat(32), chaveSolicitacao: expect.any(String) })
    expect(await screen.findByTestId('revisao-lote-aviso')).toHaveTextContent('Decisão aplicada a 3 movimentos')
  })

  it('natureza que muda os totais é avisada com antes e depois', async () => {
    montar(async () => ok([grupo()]), { previa: async () => previaOk({ mudaFluxo: true, saidasDepois: '0.00' }) })
    fireEvent.click(await screen.findByTestId('lote-grupo-g000000000001-decidir'))
    fireEvent.change(screen.getByTestId('lote-grupo-g000000000001-natureza'), { target: { value: 'TransferenciaInterna' } })
    expect(screen.queryByTestId('lote-grupo-g000000000001-categoria')).toBeNull() // natureza não leva categoria
    fireEvent.click(screen.getByTestId('lote-grupo-g000000000001-previa'))
    const f = await screen.findByTestId('lote-grupo-g000000000001-fluxo')
    expect(f).toHaveTextContent('MUDA os totais')
    expect(f).toHaveTextContent('Saídas de')
  })

  it('desmarcar movimentos envia só as exclusões e o contador acompanha; excluir todos desabilita a prévia', async () => {
    const api = montar(async () => ok([grupo()]))
    fireEvent.click(await screen.findByTestId('lote-grupo-g000000000001-decidir'))
    fireEvent.change(screen.getByTestId('lote-grupo-g000000000001-categoria'), { target: { value: 'Lazer' } })
    fireEvent.change(screen.getByTestId('lote-grupo-g000000000001-subcategoria'), { target: { value: 'Cinema' } })
    fireEvent.click(screen.getByTestId('lote-grupo-g000000000001-membro-m2'))
    expect(screen.getByTestId('lote-grupo-g000000000001-membros')).toHaveTextContent('2 de 3 marcados')
    fireEvent.click(screen.getByTestId('lote-grupo-g000000000001-previa'))
    await screen.findByTestId('lote-grupo-g000000000001-confirmacao')
    expect(api.previa.mock.calls[0]![0]).toMatchObject({ excluirMembros: ['m2'] })
  })

  it('sugestão aparece como pré-seleção que o usuário ainda confirma, e nome possivelmente cortado é avisado', async () => {
    montar(async () => ok([grupo({ sugestao: { categoria: 'Casa', subcategoria: 'Limpeza', fonte: 'ja-classificado', baseadaEm: 4 }, possivelmenteTruncado: true, seguro: false })]))
    expect(await screen.findByTestId('lote-grupo-g000000000001-sugestao')).toHaveTextContent('Casa · Limpeza')
    expect(screen.getByTestId('lote-grupo-g000000000001-sugestao')).toHaveTextContent('Você ainda confirma')
    expect(screen.getByTestId('lote-grupo-g000000000001-truncado')).toHaveTextContent('banco corta o nome')
    fireEvent.click(screen.getByTestId('lote-grupo-g000000000001-decidir'))
    expect((screen.getByTestId('lote-grupo-g000000000001-categoria') as HTMLSelectElement).value).toBe('Casa')
    expect((screen.getByTestId('lote-grupo-g000000000001-subcategoria') as HTMLSelectElement).value).toBe('Limpeza')
  })

  it('crédito de conta-salário: explica as duas leituras possíveis e não pré-seleciona nenhuma — a decisão é do usuário', async () => {
    montar(async () => ok([grupo({ sentido: 'entrada', rotulo: 'TED CONTA SALARIO FULANO TESTE', creditoContaSalario: true })]))
    const aviso = await screen.findByTestId('lote-grupo-g000000000001-conta-salario')
    expect(aviso).toHaveTextContent('conta-salário')
    expect(aviso).toHaveTextContent('Receitas / Salário')
    expect(aviso).toHaveTextContent('transferência entre contas')
    expect(screen.queryByTestId('lote-grupo-g000000000001-sugestao')).not.toBeInTheDocument()
    fireEvent.click(screen.getByTestId('lote-grupo-g000000000001-decidir'))
    expect((screen.getByTestId('lote-grupo-g000000000001-categoria') as HTMLSelectElement).value).toBe('')
  })

  it('grupo comum não mostra o aviso de conta-salário', async () => {
    montar(async () => ok([grupo()]))
    await screen.findByTestId('lote-grupo-g000000000001')
    expect(screen.queryByTestId('lote-grupo-g000000000001-conta-salario')).not.toBeInTheDocument()
  })

  it('recusa por estado antigo mostra a mensagem do backend e recarrega; nada é dado como aplicado', async () => {
    const aplicar = vi.fn(async () => ({ resultado: 'recusado', motivo: 'estado-antigo', mensagem: 'Os movimentos mudaram. Nada foi alterado.', requerRevisao: true }) as ResultadoLoteIpc)
    const api = montar(async () => ok([grupo()]), { aplicar })
    fireEvent.click(await screen.findByTestId('lote-grupo-g000000000001-decidir'))
    fireEvent.change(screen.getByTestId('lote-grupo-g000000000001-categoria'), { target: { value: 'Casa' } })
    fireEvent.change(screen.getByTestId('lote-grupo-g000000000001-subcategoria'), { target: { value: 'Reforma' } })
    fireEvent.click(screen.getByTestId('lote-grupo-g000000000001-previa'))
    fireEvent.click(await screen.findByTestId('lote-grupo-g000000000001-confirmar'))
    expect(await screen.findByTestId('lote-grupo-g000000000001-mensagem')).toHaveTextContent('Nada foi alterado')
    expect(screen.queryByTestId('revisao-lote-aviso')).toBeNull()
    expect(api.obter.mock.calls.length).toBeGreaterThanOrEqual(2)
  })

  it('lotes recentes: desfazer exige confirmação e informa o que foi mantido por ter sido alterado depois', async () => {
    const desfazer = vi.fn(async () => ({ resultado: 'revertido', revertidos: 2, naoRevertidos: 1 }) as ResultadoLoteIpc)
    montar(
      async () => ok([], { lotes: [{ ref: 'l1', rotulo: 'LOJA TESTE', quantidade: 3, categoria: 'Casa', subcategoria: 'Reforma', tipoEconomico: null, estado: 'aplicado', criadoEm: '2026-10-15T10:00:00Z', revertidoEm: null, itensNaoRevertidos: 0 }] }),
      { desfazer }
    )
    fireEvent.click(await screen.findByTestId('lote-recente-l1-desfazer'))
    expect(desfazer).not.toHaveBeenCalled()
    expect(screen.getByTestId('lote-recente-l1-confirmacao')).toHaveTextContent('exceto os que você alterou depois')
    fireEvent.click(screen.getByTestId('lote-recente-l1-confirmar'))
    expect(await screen.findByTestId('revisao-lote-aviso')).toHaveTextContent('1 não foram desfeitos porque você os alterou depois')
  })

  it('lote já desfeito não oferece desfazer de novo', async () => {
    montar(async () => ok([], { lotes: [{ ref: 'l2', rotulo: 'X', quantidade: 1, categoria: 'Casa', subcategoria: 'Reforma', tipoEconomico: null, estado: 'revertido', criadoEm: '2026-10-15T10:00:00Z', revertidoEm: '2026-10-15T11:00:00Z', itensNaoRevertidos: 0 }] }))
    expect(await screen.findByTestId('lote-recente-l2')).toHaveTextContent('desfeita')
    expect(screen.queryByTestId('lote-recente-l2-desfazer')).toBeNull()
  })
})

describe('RevisaoLoteCategorizacao — grupo seguro, exceções, prioridade e "lembrar"', () => {
  const G = 'g000000000001'
  const escolher = () => {
    fireEvent.change(screen.getByTestId(`lote-grupo-${G}-categoria`), { target: { value: 'Casa' } })
    fireEvent.change(screen.getByTestId(`lote-grupo-${G}-subcategoria`), { target: { value: 'Reforma' } })
  }

  it('a explicação diz que a ordem é pelo número de movimentos (nunca pelo valor) e que só "Lembrar" cria regra', async () => {
    montar(async () => ok([grupo()]))
    const t = await screen.findByTestId('revisao-lote-explicacao')
    expect(t).toHaveTextContent('nunca pelo valor')
    expect(t).toHaveTextContent('só se você marcar "Lembrar esta escolha"')
  })

  it('grupo NÃO seguro (nome cortado) começa com NENHUM movimento marcado: a prévia só habilita depois de marcar', async () => {
    const api = montar(async () => ok([grupo({ possivelmenteTruncado: true, seguro: false })]))
    expect(await screen.findByTestId(`lote-grupo-${G}-truncado`)).toHaveTextContent('Nenhum movimento vem marcado')
    fireEvent.click(screen.getByTestId(`lote-grupo-${G}-decidir`))
    escolher()
    expect(screen.getByTestId(`lote-grupo-${G}-membros`)).toHaveTextContent('0 de 3 marcados')
    expect(screen.getByTestId(`lote-grupo-${G}-previa`)).toBeDisabled()
    fireEvent.click(screen.getByTestId(`lote-grupo-${G}-membro-m1`))
    expect(screen.getByTestId(`lote-grupo-${G}-previa`)).toBeEnabled()
    fireEvent.click(screen.getByTestId(`lote-grupo-${G}-previa`))
    await screen.findByTestId(`lote-grupo-${G}-confirmacao`)
    expect(api.previa.mock.calls[0]![0]).toMatchObject({ excluirMembros: ['m2', 'm3'] })
  })

  it('outro motivo de grupo não seguro (conta-salário/sentido indefinido) também explica e começa desmarcado', async () => {
    montar(async () => ok([grupo({ seguro: false, creditoContaSalario: true })]))
    expect(await screen.findByTestId(`lote-grupo-${G}-nao-seguro`)).toHaveTextContent('Nenhum movimento vem marcado')
    fireEvent.click(screen.getByTestId(`lote-grupo-${G}-decidir`))
    expect(screen.getByTestId(`lote-grupo-${G}-membros`)).toHaveTextContent('0 de 3 marcados')
  })

  it('movimento que você já recusou antes (exceção) começa desmarcado e é identificado; os demais seguem marcados', async () => {
    const membros = [
      { ref: 'm1', data: '2026-03-01', valor: '50.00', excecao: false },
      { ref: 'm2', data: '2026-03-02', valor: '50.00', excecao: true },
      { ref: 'm3', data: '2026-03-03', valor: '50.00', excecao: false }
    ]
    const api = montar(async () => ok([grupo({ membros })]))
    expect(await screen.findByTestId(`lote-grupo-${G}-excecoes`)).toHaveTextContent('já recusou')
    fireEvent.click(screen.getByTestId(`lote-grupo-${G}-decidir`))
    escolher()
    expect(screen.getByTestId(`lote-grupo-${G}-membros`)).toHaveTextContent('2 de 3 marcados')
    expect(screen.getByTestId(`lote-grupo-${G}-membro-m2`)).not.toBeChecked()
    expect(screen.getByTestId(`lote-grupo-${G}-membros`)).toHaveTextContent('você recusou antes')
    fireEvent.click(screen.getByTestId(`lote-grupo-${G}-previa`))
    await screen.findByTestId(`lote-grupo-${G}-confirmacao`)
    expect(api.previa.mock.calls[0]![0]).toMatchObject({ excluirMembros: ['m2'] })
  })

  it('"Lembrar esta escolha" só aparece quando o padrão é aprendível, vem DESLIGADO, e liga um pedido com lembrar=true e o aviso do que vai acontecer', async () => {
    const api = montar(async () => ok([grupo({ ensina: { nivel: 'N1', ativaNaHora: true } })]), { previa: async (i) => previaOk({ ensinaDepois: (i as { lembrar?: boolean }).lembrar ? { nivel: 'N1', ativaNaHora: true } : null }) })
    fireEvent.click(await screen.findByTestId(`lote-grupo-${G}-decidir`))
    escolher()
    const caixa = screen.getByTestId(`lote-grupo-${G}-lembrar-caixa`) as HTMLInputElement
    expect(caixa.checked).toBe(false)
    expect(screen.getByTestId(`lote-grupo-${G}-lembrar`)).toHaveTextContent('serão classificados sozinhos')
    fireEvent.click(screen.getByTestId(`lote-grupo-${G}-previa`))
    await screen.findByTestId(`lote-grupo-${G}-confirmacao`)
    expect(api.previa.mock.calls[0]![0]).toMatchObject({ lembrar: false })
    expect(screen.queryByTestId(`lote-grupo-${G}-ensina`)).toBeNull()
    fireEvent.click(screen.getByTestId(`lote-grupo-${G}-voltar`))
    fireEvent.click(screen.getByTestId(`lote-grupo-${G}-lembrar-caixa`))
    fireEvent.click(screen.getByTestId(`lote-grupo-${G}-previa`))
    expect(await screen.findByTestId(`lote-grupo-${G}-ensina`)).toHaveTextContent('classificados sozinhos')
    expect(api.previa.mock.calls[1]![0]).toMatchObject({ lembrar: true })
    fireEvent.click(screen.getByTestId(`lote-grupo-${G}-confirmar`))
    await waitFor(() => expect(api.aplicar).toHaveBeenCalledTimes(1))
    expect(api.aplicar.mock.calls[0]![0]).toMatchObject({ lembrar: true })
  })

  it('padrão N2/N3: o aviso diz que vira sugestão e só classifica sozinho depois de uma 2ª decisão; sem padrão aprendível, nem mostra a opção', async () => {
    montar(async () => ok([grupo({ ensina: { nivel: 'N2', ativaNaHora: false } }), grupo({ ref: 'g000000000002', ensina: null, impressao: 'b'.repeat(32) })]))
    fireEvent.click(await screen.findByTestId(`lote-grupo-${G}-decidir`))
    expect(screen.getByTestId(`lote-grupo-${G}-lembrar`)).toHaveTextContent('segunda decisão')
    fireEvent.click(screen.getByRole('button', { name: 'Cancelar' }))
    fireEvent.click(screen.getByTestId('lote-grupo-g000000000002-decidir'))
    expect(screen.queryByTestId('lote-grupo-g000000000002-lembrar')).toBeNull()
  })

  it.each([
    ['suspensa', 'nao-memorizada-conflito', 'aqui ele não volta a ser lembrado', 'não será memorizada', 'não foi memorizada'],
    ['desativada', 'reaprendida', 'marcar aqui faz o Aureon voltar a lembrar', 'vai voltar a lembrar', 'voltou a lembrar'],
    [null, 'registrada-protegida', 'serão classificados sozinhos', 'regra financeira protegida', 'regra financeira protegida']
  ] as const)('Regra existente %s — a caixa, a prévia e o aviso final dizem o que a gravação faz (%s)', async (regraExistente, situacao, dica, textoPrevia, textoFinal) => {
    const api = montar(async () => ok([grupo({ ensina: { nivel: 'N1', ativaNaHora: regraExistente === null, regraExistente } })]), {
      previa: async (i) => previaOk({ ensinaDepois: (i as { lembrar?: boolean }).lembrar ? { nivel: 'N1', ativaNaHora: situacao === 'reaprendida', situacao } : null }),
      aplicar: async () => ({ resultado: 'aplicado', loteRef: 'l1', aplicados: 3, aprendizado: situacao }) as ResultadoLoteIpc
    })
    fireEvent.click(await screen.findByTestId(`lote-grupo-${G}-decidir`))
    escolher()
    expect(screen.getByTestId(`lote-grupo-${G}-lembrar`)).toHaveTextContent(dica)
    expect((screen.getByTestId(`lote-grupo-${G}-lembrar-caixa`) as HTMLInputElement).checked).toBe(false)
    fireEvent.click(screen.getByTestId(`lote-grupo-${G}-lembrar-caixa`))
    fireEvent.click(screen.getByTestId(`lote-grupo-${G}-previa`))
    const ensina = await screen.findByTestId(`lote-grupo-${G}-ensina`)
    expect(ensina).toHaveTextContent(textoPrevia)
    if (situacao !== 'reaprendida') expect(ensina).not.toHaveTextContent('vai lembrar')
    fireEvent.click(screen.getByTestId(`lote-grupo-${G}-confirmar`))
    const aviso = await screen.findByTestId('revisao-lote-aviso')
    expect(aviso).toHaveTextContent('Decisão aplicada a 3 movimentos')
    expect(aviso).toHaveTextContent(textoFinal)
  })

  it('"aceitar sugestões confiáveis" nunca ensina nem leva movimento recusado antes', async () => {
    const membros = [
      { ref: 'm1', data: '2026-03-01', valor: '50.00', excecao: false },
      { ref: 'm2', data: '2026-03-02', valor: '50.00', excecao: true }
    ]
    const api = montar(async () => ok([grupo({ membros, quantidade: 2, sugestao: { categoria: 'Casa', subcategoria: 'Reforma', fonte: 'regra-aprendida', baseadaEm: null } })]))
    fireEvent.click(await screen.findByTestId('lote-aceitar-confiaveis'))
    await waitFor(() => expect(api.aplicar).toHaveBeenCalledTimes(1))
    expect(api.aplicar.mock.calls[0]![0]).toMatchObject({ excluirMembros: ['m2'] })
    expect((api.aplicar.mock.calls[0]![0] as { lembrar?: boolean }).lembrar).toBeUndefined()
  })

  it('sugestões do histórico do usuário (uma compra) e de padrão candidato são pré-seleção com texto próprio', async () => {
    montar(async () => ok([grupo({ sugestao: { categoria: 'Casa', subcategoria: 'Reforma', fonte: 'historico-do-cliente', baseadaEm: 1 } })]))
    expect(await screen.findByTestId(`lote-grupo-${G}-sugestao`)).toHaveTextContent('UMA compra assim')
    fireEvent.click(screen.getByTestId(`lote-grupo-${G}-decidir`))
    expect((screen.getByTestId(`lote-grupo-${G}-categoria`) as HTMLSelectElement).value).toBe('Casa')
  })

  it('sugestão por classe de comerciante é pré-seleção com texto próprio e exige a confirmação da pessoa', async () => {
    montar(async () => ok([grupo({ sugestao: { categoria: 'Casa', subcategoria: 'Reforma', fonte: 'classe-do-comerciante', baseadaEm: null } })]))
    expect(await screen.findByTestId(`lote-grupo-${G}-sugestao`)).toHaveTextContent('estabelecimentos deste tipo')
    expect(screen.getByTestId(`lote-grupo-${G}-sugestao`)).toHaveTextContent('Você ainda confirma')
    fireEvent.click(screen.getByTestId(`lote-grupo-${G}-decidir`))
    expect((screen.getByTestId(`lote-grupo-${G}-categoria`) as HTMLSelectElement).value).toBe('Casa')
  })

  it('desfazer um lote que ensinou informa que a regra lembrada também foi desativada', async () => {
    const lote = { ref: 'l1', rotulo: 'LOJA TESTE', quantidade: 3, categoria: 'Casa', subcategoria: 'Reforma', tipoEconomico: null, estado: 'aplicado' as const, criadoEm: '2026-03-04T10:00:00Z', revertidoEm: null, itensNaoRevertidos: 0 }
    montar(async () => ok([], { lotes: [lote] }), { desfazer: async () => ({ resultado: 'revertido', revertidos: 3, naoRevertidos: 0, regraDesativada: true }) })
    fireEvent.click(await screen.findByTestId('lote-recente-l1-desfazer'))
    fireEvent.click(screen.getByTestId('lote-recente-l1-confirmar'))
    expect(await screen.findByTestId('revisao-lote-aviso')).toHaveTextContent('também foi desativado')
  })
})

/** PIX/TED sem finalidade identificada: acesso permanente, filtros, histórico da contraparte e reclassificação em lote com exceções. */
describe('RevisaoLoteCategorizacao — escopo sem finalidade', () => {
  const SF = 'g0000000000sf'
  const grupoSem = (p: Partial<GrupoRevisaoLoteIpc> = {}): GrupoRevisaoLoteIpc =>
    grupo({
      ref: SF,
      escopo: 'sem-finalidade',
      rotulo: 'PIX ENVIADO PESSOA UM SINTETICA',
      quantidade: 3,
      membros: [
        { ref: 'm1', data: '2026-02-10', valor: '150.00', excecao: false, instituicao: 'Conta Santander', documentoNome: 'extrato-fev.pdf' },
        { ref: 'm2', data: '2026-03-12', valor: '80.00', excecao: false, instituicao: 'Conta Santander', documentoNome: 'extrato-mar.pdf' },
        { ref: 'm3', data: '2026-04-05', valor: '95.00', excecao: false, instituicao: 'Conta C6', documentoNome: 'extrato-abr.pdf' }
      ],
      ...p
    })
  const outro = grupoSem({ ref: 'g0000000000s2', sentido: 'entrada', rotulo: 'PIX RECEBIDO PESSOA DOIS SINTETICA', quantidade: 1, membros: [{ ref: 'm1', data: '2026-03-20', valor: '300.00', excecao: false, instituicao: 'Conta C6', documentoNome: 'extrato-mar.pdf' }] })

  function montarSem(grupos: GrupoRevisaoLoteIpc[]) {
    const api = {
      obter: vi.fn(async () => ok([], { semFinalidade: grupos })),
      previa: vi.fn(async (_i: unknown) => previaOk({ quantidade: 2 })),
      aplicar: vi.fn(async (_i: unknown) => ({ resultado: 'aplicado', loteRef: 'l1', aplicados: 2 }) as ResultadoLoteIpc),
      desfazer: vi.fn(async () => ({ resultado: 'revertido', revertidos: 0, naoRevertidos: 0 }) as ResultadoLoteIpc),
      historicoContraparte: vi.fn(async (_i: unknown) => ({
        estado: 'ok' as const,
        contraparte: 'PIX ENVIADO PESSOA UM SINTETICA',
        movimentos: [
          { data: '2026-02-10', valor: '150.00', sentido: 'saida' as const, instituicao: 'Conta Santander', documentoNome: 'extrato-fev.pdf', situacao: { tipo: 'sem-finalidade' as const } },
          { data: '2026-03-12', valor: '6000.00', sentido: 'saida' as const, instituicao: 'Conta Santander', documentoNome: 'extrato-mar.pdf', situacao: { tipo: 'obrigatoria' as const } },
          { data: '2026-04-05', valor: '95.00', sentido: 'saida' as const, instituicao: 'Conta C6', documentoNome: null, situacao: { tipo: 'classificada' as const, categoria: 'Presentes', subcategoria: 'Família', tipoEconomico: null, origem: 'manual' as const } }
        ],
        totalEntradas: '0.00',
        totalSaidas: '6245.00',
        possivelmenteTruncado: false
      }))
    }
    ;(window as unknown as { aureon: unknown }).aureon = {
      revisaoLote: api,
      taxonomia: { listar: async () => [{ categoria: 'Presentes', subcategoria: 'Família' }, { categoria: 'Casa', subcategoria: 'Reforma' }] }
    }
    render(<RevisaoLoteCategorizacao escopo="sem-finalidade" />)
    return api
  }

  it('resume quantos movimentos e grupos há, diz que não são pendências obrigatórias e fica recolhido por padrão', async () => {
    montarSem([grupoSem(), outro])
    const resumo = await screen.findByTestId('sem-finalidade-resumo')
    expect(resumo).toHaveTextContent('PIX e TED sem finalidade identificada')
    expect(resumo).toHaveTextContent('4 movimentos de 2 grupos')
    expect(resumo).toHaveTextContent('não são pendências obrigatórias')
    expect((screen.getByTestId('sem-finalidade-detalhes') as HTMLDetailsElement).open).toBe(false)
    expect(screen.getByTestId('sem-finalidade-explicacao')).toHaveTextContent('abaixo de R$ 5.000,00')
  })

  it('sem nenhum PIX/TED sem finalidade: não renderiza nada', async () => {
    const api = montarSem([])
    await waitFor(() => expect(api.obter).toHaveBeenCalled())
    await new Promise((r) => setTimeout(r, 0))
    expect(screen.queryByTestId('revisao-sem-finalidade')).toBeNull()
  })

  it('filtra por contraparte, por entrada/saída e por período', async () => {
    montarSem([grupoSem(), outro])
    await screen.findByTestId(`lote-grupo-${SF}`)
    expect(screen.getByTestId('lote-grupo-g0000000000s2')).toBeInTheDocument()

    fireEvent.change(screen.getByTestId('sem-finalidade-busca'), { target: { value: 'dois' } })
    expect(screen.queryByTestId(`lote-grupo-${SF}`)).toBeNull()
    expect(screen.getByTestId('lote-grupo-g0000000000s2')).toBeInTheDocument()

    fireEvent.change(screen.getByTestId('sem-finalidade-busca'), { target: { value: '' } })
    fireEvent.change(screen.getByTestId('sem-finalidade-direcao'), { target: { value: 'saida' } })
    expect(screen.getByTestId(`lote-grupo-${SF}`)).toBeInTheDocument()
    expect(screen.queryByTestId('lote-grupo-g0000000000s2')).toBeNull()

    fireEvent.change(screen.getByTestId('sem-finalidade-direcao'), { target: { value: 'todas' } })
    fireEvent.change(screen.getByTestId('sem-finalidade-de'), { target: { value: '2026-03-15' } })
    fireEvent.change(screen.getByTestId('sem-finalidade-ate'), { target: { value: '2026-03-31' } })
    expect(screen.queryByTestId(`lote-grupo-${SF}`)).toBeNull() // o grupo da pessoa um não tem movimento nesse período
    expect(screen.getByTestId('lote-grupo-g0000000000s2')).toBeInTheDocument()
  })

  it('consulta o histórico da contraparte e mostra cada situação, inclusive a de valor material que segue pendente', async () => {
    const api = montarSem([grupoSem()])
    fireEvent.click(await screen.findByTestId(`lote-grupo-${SF}-historico`))
    const lista = await screen.findByTestId(`lote-grupo-${SF}-historico-lista`)
    expect(api.historicoContraparte).toHaveBeenCalledWith({ grupoRef: SF })
    expect(lista).toHaveTextContent('Sem finalidade')
    expect(lista).toHaveTextContent('Decisão pendente')
    expect(lista).toHaveTextContent('Presentes · Família')
    expect(lista).toHaveTextContent('extrato-fev.pdf')
    fireEvent.click(screen.getByTestId(`lote-grupo-${SF}-historico`)) // oculta
    expect(screen.queryByTestId(`lote-grupo-${SF}-historico-lista`)).toBeNull()
  })

  it('reclassifica por contraparte com exceções: o período define quem começa marcado, a pessoa tira outros, e a prévia/confirmação levam só os marcados', async () => {
    const api = montarSem([grupoSem()])
    fireEvent.change(await screen.findByTestId('sem-finalidade-de'), { target: { value: '2026-03-01' } }) // m1 (fev) fica de fora
    fireEvent.click(screen.getByTestId(`lote-grupo-${SF}-decidir`))
    expect((screen.getByTestId(`lote-grupo-${SF}-membro-m1`) as HTMLInputElement).checked).toBe(false)
    expect((screen.getByTestId(`lote-grupo-${SF}-membro-m2`) as HTMLInputElement).checked).toBe(true)
    expect(screen.getByTestId(`lote-grupo-${SF}-membros`)).toHaveTextContent('extrato-abr.pdf')
    expect(screen.getByTestId(`lote-grupo-${SF}-membros`)).toHaveTextContent('Conta C6')
    fireEvent.change(screen.getByTestId(`lote-grupo-${SF}-categoria`), { target: { value: 'Presentes' } })
    fireEvent.change(screen.getByTestId(`lote-grupo-${SF}-subcategoria`), { target: { value: 'Família' } })
    fireEvent.click(screen.getByTestId(`lote-grupo-${SF}-previa`))
    await waitFor(() => expect(api.previa).toHaveBeenCalledTimes(1))
    expect(api.previa.mock.calls[0]![0]).toMatchObject({ grupoRef: SF, excluirMembros: ['m1'], alvo: { categoria: 'Presentes', subcategoria: 'Família' } })
    fireEvent.click(await screen.findByTestId(`lote-grupo-${SF}-confirmar`))
    await waitFor(() => expect(api.aplicar).toHaveBeenCalledTimes(1))
    expect(api.aplicar.mock.calls[0]![0]).toMatchObject({ grupoRef: SF, excluirMembros: ['m1'] })
    expect((api.aplicar.mock.calls[0]![0] as { chaveSolicitacao: string }).chaveSolicitacao).toMatch(/\S{8,}/)
    expect(await screen.findByTestId('revisao-lote-aviso')).toHaveTextContent('Decisão aplicada a')
  })

  it('na seção de pendências obrigatórias, os sem finalidade aparecem só como contagem à parte (nunca como pendência)', async () => {
    montar(async () => ok([grupo()], { resumo: { total: 10, comCategoria: 2, soPeloTipo: 0, semFinalidade: 5, resolvidas: 3, pendentes: 2, foraDeGrupo: 0, metaResolvidas: 8, faltam: 5, decisoesEstimadas: 2, movimentosEmGrupos: 2 } }))
    expect(await screen.findByTestId('revisao-lote-sem-finalidade')).toHaveTextContent('PIX/TED sem finalidade identificada, fora das pendências obrigatórias')
    expect(screen.getByTestId('revisao-lote-sem-finalidade')).toHaveTextContent('5')
  })
})

describe('PIX/TED materiais sem finalidade: primeiro nível, sem contar duas vezes', () => {
  const material = grupo({ ref: 'g00000000mat1', rotulo: 'PIX RECEBIDO PESSOA SINTETICA', quantidade: 1, totalValor: '12.345,67', pixTedMaterial: true, membros: [{ ref: 'm1', data: '2026-03-02', valor: '12.345,67', excecao: false }] })
  const comum = grupo({ ref: 'g00000000com1', rotulo: 'LOJA TESTE' })
  const dados = () => ok([material, comum], { resumo: { total: 10, comCategoria: 2, soPeloTipo: 0, resolvidas: 3, pendentes: 4, foraDeGrupo: 0, metaResolvidas: 8, faltam: 5, decisoesEstimadas: 2, movimentosEmGrupos: 4, pixTedMateriais: { quantidade: 1, valor: '12345.67' } } })

  it('a seção "precisa de você" mostra só os grupos materiais, com a quantidade e o valor do backend', async () => {
    ;(window as unknown as { aureon: unknown }).aureon = { revisaoLote: { obter: vi.fn(async () => dados()), previa: vi.fn(), aplicar: vi.fn(), desfazer: vi.fn() }, taxonomia: { listar: async () => [] } }
    render(<RevisaoPixTedMaterial />)
    expect(await screen.findByTestId('revisao-pix-material-cabecalho')).toHaveTextContent('1 PIX/TED de R$ 5 mil ou mais sem finalidade')
    expect(screen.getByTestId('revisao-pix-material-explicacao')).toHaveTextContent('R$ 12.345,67 no total')
    expect(screen.getByText('PIX RECEBIDO PESSOA SINTETICA')).toBeInTheDocument()
    expect(screen.queryByText('LOJA TESTE')).not.toBeInTheDocument()
  })

  it('a revisão em lote comum (para conferir) não repete os grupos materiais', async () => {
    montar(async () => dados())
    expect(await screen.findByTestId('revisao-lote-cabecalho')).toBeInTheDocument()
    expect(screen.getByText('LOJA TESTE')).toBeInTheDocument()
    expect(screen.queryByText('PIX RECEBIDO PESSOA SINTETICA')).not.toBeInTheDocument()
  })

  it('sem grupos materiais a seção some sozinha', async () => {
    const obter = vi.fn(async () => ok([comum]))
    ;(window as unknown as { aureon: unknown }).aureon = { revisaoLote: { obter, previa: vi.fn(), aplicar: vi.fn(), desfazer: vi.fn() }, taxonomia: { listar: async () => [] } }
    const { container } = render(<RevisaoPixTedMaterial />)
    await waitFor(() => expect(obter).toHaveBeenCalled())
    expect(container.querySelector('[data-testid="revisao-pix-material"]')).toBeNull()
  })
})

describe('Toda decisão em lote avisa as contagens e os totais (selo do menu, cabeçalho das pendências, grupo Despesas)', () => {
  function ouvir() {
    const pendencias = vi.fn()
    const classificacao = vi.fn()
    window.addEventListener('aureon:pendencias-mudaram', pendencias)
    window.addEventListener('aureon:classificacao-mudou', classificacao)
    return { pendencias, classificacao, parar: () => { window.removeEventListener('aureon:pendencias-mudaram', pendencias); window.removeEventListener('aureon:classificacao-mudou', classificacao) } }
  }

  it('aplicar uma decisão emite os dois avisos; antes de confirmar (prévia) nada é avisado', async () => {
    const o = ouvir()
    try {
      montar(async () => ok([grupo()]))
      fireEvent.click(await screen.findByTestId('lote-grupo-g000000000001-decidir'))
      fireEvent.change(screen.getByTestId('lote-grupo-g000000000001-natureza'), { target: { value: 'TransferenciaInterna' } })
      fireEvent.click(screen.getByTestId('lote-grupo-g000000000001-previa'))
      await screen.findByTestId('lote-grupo-g000000000001-confirmacao')
      expect(o.pendencias).not.toHaveBeenCalled()
      fireEvent.click(screen.getByTestId('lote-grupo-g000000000001-confirmar'))
      await screen.findByTestId('revisao-lote-aviso')
      expect(o.pendencias).toHaveBeenCalledTimes(1)
      expect(o.classificacao).toHaveBeenCalledTimes(1)
    } finally {
      o.parar()
    }
  })

  it('decisão recusada pelo backend não avisa nada (nada mudou)', async () => {
    const o = ouvir()
    try {
      montar(async () => ok([grupo()]), { aplicar: async () => ({ resultado: 'recusado', mensagem: 'O grupo mudou.' }) as ResultadoLoteIpc })
      fireEvent.click(await screen.findByTestId('lote-grupo-g000000000001-decidir'))
      fireEvent.change(screen.getByTestId('lote-grupo-g000000000001-natureza'), { target: { value: 'TransferenciaInterna' } })
      fireEvent.click(screen.getByTestId('lote-grupo-g000000000001-previa'))
      fireEvent.click(await screen.findByTestId('lote-grupo-g000000000001-confirmar'))
      await screen.findByText('O grupo mudou.')
      expect(o.pendencias).not.toHaveBeenCalled()
    } finally {
      o.parar()
    }
  })

  it('desfazer um lote também avisa (os totais voltam ao estado anterior)', async () => {
    const o = ouvir()
    try {
      montar(async () => ok([], { lotes: [{ ref: 'l1', rotulo: 'LOJA TESTE', quantidade: 3, categoria: null, subcategoria: null, tipoEconomico: 'TransferenciaInterna', estado: 'aplicado', criadoEm: '2026-10-15T10:00:00Z', revertidoEm: null, itensNaoRevertidos: 0 }] }))
      fireEvent.click(await screen.findByTestId('lote-recente-l1-desfazer'))
      fireEvent.click(screen.getByTestId('lote-recente-l1-confirmar'))
      await screen.findByTestId('revisao-lote-aviso')
      expect(o.pendencias).toHaveBeenCalledTimes(1)
      expect(o.classificacao).toHaveBeenCalledTimes(1)
    } finally {
      o.parar()
    }
  })
})
