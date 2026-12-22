// @vitest-environment jsdom
import { describe, expect, it, vi } from 'vitest'
import { render, screen, waitFor } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { ReceitasManuais } from './ReceitasManuais'
import type { CandidatoReceitaManualIpc, ReceitaManualIpc, ResultadoReceitaManualIpc } from '../../../application/ipc-contract'

/** Receitas manuais (UI): só apresenta o DTO e envia ações; candidatos separados com decisão por token; máscara de privacidade; sem ids internos. */
const PERIODO = { ano: 2026, mes: 5 }
const cand = (n: number, p: Partial<CandidatoReceitaManualIpc> = {}): CandidatoReceitaManualIpc => ({
  token: `${String(n).padStart(2, '0')}`.repeat(12),
  origem: 'Provento BTG · Dividendo',
  descricao: `DESCRICAO SENSIVEL ${n}`,
  data: '2026-05-05',
  valor: '10.10',
  decisao: null,
  ...p
})
const receita = (p: Partial<ReceitaManualIpc> = {}): ReceitaManualIpc => ({
  chave: 'chave-receita-0001',
  descricao: 'Aluguel de maio',
  valor: '10.10',
  data: '2026-05-05',
  categoria: 'Receitas',
  subcategoria: null,
  estado: 'ativa',
  versao: 1,
  criadoEm: '2026-06-01T12:00:00.000Z',
  atualizadoEm: '2026-06-01T12:00:00.000Z',
  coincidencia: { estado: 'sem-candidato', candidatos: [], fontes: { transacoes: 'consultada', btg: 'sem-cobertura' } },
  entraNaSoma: true,
  historico: [{ rotulo: 'registro', anterior: null, novo: 'criada', dinheiro: false, motivo: null, quando: '2026-06-01T12:00:00.000Z' }],
  ...p
})
const pendente = (candidatos: CandidatoReceitaManualIpc[]) =>
  receita({ coincidencia: { estado: 'pendente-decisao', candidatos, fontes: { transacoes: 'consultada', btg: 'consultada' } }, entraNaSoma: false })

function api(listas: ReceitaManualIpc[][], extra: Partial<Record<'cadastrar' | 'editar' | 'cancelar' | 'decidir' | 'desfazer', ReturnType<typeof vi.fn>>> = {}) {
  const ok = (r: ReceitaManualIpc): ResultadoReceitaManualIpc => ({ ok: true, receita: r })
  let i = 0
  const listar = vi.fn().mockImplementation(async () => listas[Math.min(i++, listas.length - 1)])
  const mocks = {
    listar,
    cadastrar: extra.cadastrar ?? vi.fn().mockResolvedValue(ok(receita())),
    editar: extra.editar ?? vi.fn().mockResolvedValue(ok(receita())),
    cancelar: extra.cancelar ?? vi.fn().mockResolvedValue(ok(receita())),
    decidir: extra.decidir ?? vi.fn().mockResolvedValue(ok(receita())),
    desfazer: extra.desfazer ?? vi.fn().mockResolvedValue(ok(receita()))
  }
  ;(window as unknown as { aureon: unknown }).aureon = { receitasManuais: mocks }
  return mocks
}
const naoMascara = (t: string) => t
const mascara = () => '••••••'

describe('ReceitasManuais — estados e candidatos', () => {
  it('lista vazia: declara "nenhuma receita registrada", com a nota de que nada é criado sozinho (nem para salário do extrato)', async () => {
    api([[]])
    render(<ReceitasManuais periodo={PERIODO} mascarar={naoMascara} onAlterado={vi.fn()} />)
    await waitFor(() => expect(screen.getByTestId('receitas-manuais-vazio')).toBeInTheDocument())
    expect(screen.getByTestId('receitas-manuais-nota')).toHaveTextContent('só o que NÃO aparece em nenhum documento importado')
    // a regra completa fica no expansível "Como funciona" (presente no DOM, fechado por padrão)
    expect(screen.getByTestId('receitas-manuais-como-funciona')).not.toHaveAttribute('open')
    expect(screen.getByTestId('receitas-manuais-como-funciona')).toHaveTextContent('nunca cria receita manual sozinho')
    expect(screen.getByTestId('receitas-manuais-como-funciona')).toHaveTextContent('salário')
  })

  it('falha ao ler nunca vira "nenhuma receita": mostra o erro', async () => {
    ;(window as unknown as { aureon: unknown }).aureon = { receitasManuais: { listar: vi.fn().mockRejectedValue(new Error('x')) } }
    render(<ReceitasManuais periodo={PERIODO} mascarar={naoMascara} onAlterado={vi.fn()} />)
    await waitFor(() => expect(screen.getByTestId('receitas-manuais-erro')).toHaveTextContent('não significa que não existam'))
    expect(screen.queryByTestId('receitas-manuais-vazio')).not.toBeInTheDocument()
  })

  it('cada estado tem rótulo e texto próprios; só sem-candidato e distinto entram na soma (data-entra-na-soma)', async () => {
    const lista = [
      receita({ chave: 'chave-livre-0001' }),
      receita({ chave: 'chave-pend-0002', coincidencia: { estado: 'pendente-decisao', candidatos: [cand(1)], fontes: { transacoes: 'consultada', btg: 'consultada' } }, entraNaSoma: false }),
      receita({ chave: 'chave-vinc-0003', coincidencia: { estado: 'vinculado-documental', candidatos: [cand(2, { decisao: 'vinculado' })], fontes: { transacoes: 'consultada', btg: 'consultada' } }, entraNaSoma: false }),
      receita({ chave: 'chave-dist-0004', coincidencia: { estado: 'confirmado-distinto', candidatos: [cand(3, { decisao: 'distinto' })], fontes: { transacoes: 'consultada', btg: 'consultada' } }, entraNaSoma: true }),
      receita({ chave: 'chave-indi-0005', coincidencia: { estado: 'verificacao-indisponivel', candidatos: [], fontes: { transacoes: 'consultada', btg: 'identidade-bloqueada' } }, entraNaSoma: false }),
      receita({ chave: 'chave-canc-0006', estado: 'cancelada', coincidencia: null, entraNaSoma: false })
    ]
    api([lista])
    render(<ReceitasManuais periodo={PERIODO} mascarar={naoMascara} onAlterado={vi.fn()} />)
    await waitFor(() => expect(screen.getByTestId('receita-manual-chave-livre-0001')).toBeInTheDocument())
    const el = (c: string) => screen.getByTestId(`receita-manual-${c}`)
    expect(el('chave-livre-0001')).toHaveAttribute('data-entra-na-soma', 'sim')
    expect(el('chave-pend-0002')).toHaveAttribute('data-entra-na-soma', 'nao')
    expect(el('chave-vinc-0003')).toHaveAttribute('data-entra-na-soma', 'nao')
    expect(el('chave-dist-0004')).toHaveAttribute('data-entra-na-soma', 'sim')
    expect(el('chave-indi-0005')).toHaveAttribute('data-entra-na-soma', 'nao')
    expect(el('chave-canc-0006')).toHaveAttribute('data-entra-na-soma', 'nao')
    expect(screen.getByTestId('receita-manual-chave-pend-0002-estado')).toHaveTextContent('NÃO entra na soma')
    expect(screen.getByTestId('receita-manual-chave-vinc-0003-estado')).toHaveTextContent('Vinculada ao crédito documental')
    expect(screen.getByTestId('receita-manual-chave-indi-0005-estado')).toHaveTextContent('Verificação indisponível')
    expect(screen.getByTestId('receita-manual-chave-canc-0006-estado')).toHaveTextContent('Cancelada')
    expect(screen.queryByTestId('receita-manual-chave-canc-0006-editar')).not.toBeInTheDocument() // cancelada não edita
  })

  it('vários candidatos aparecem SEPARADOS, cada um com as suas ações; a descrição e o valor passam pela máscara de privacidade', async () => {
    api([[pendente([cand(1), cand(2)])]])
    render(<ReceitasManuais periodo={PERIODO} mascarar={mascara} onAlterado={vi.fn()} />)
    await waitFor(() => expect(screen.getByTestId('receita-manual-chave-receita-0001-candidatos')).toBeInTheDocument())
    for (const n of [1, 2]) {
      const t = cand(n).token
      expect(screen.getByTestId(`receita-manual-candidato-${t}-vincular`)).toBeInTheDocument()
      expect(screen.getByTestId(`receita-manual-candidato-${t}-distinto`)).toBeInTheDocument()
      expect(screen.getByTestId(`receita-manual-candidato-${t}-descricao`)).toHaveTextContent('••••••')
      expect(screen.getByTestId(`receita-manual-candidato-${t}-valor`)).toHaveTextContent('••••••')
    }
    expect(document.body.textContent).not.toContain('DESCRICAO SENSIVEL')
    expect(document.body.textContent).not.toContain('10,10') // valor mascarado (candidato e receita)
    expect(screen.getByTestId('receita-manual-chave-receita-0001-candidatos')).toHaveTextContent('Coincidência é só um aviso')
  })

  it('decidir: envia SÓ chave e token do candidato (nunca ids), depois RELÊ a lista e avisa o Financeiro; nada é resolvido sozinho', async () => {
    const decidido = pendente([cand(1, { decisao: 'distinto' }), cand(2)])
    const m = api([[pendente([cand(1), cand(2)])], [decidido]])
    const onAlterado = vi.fn()
    const user = userEvent.setup()
    render(<ReceitasManuais periodo={PERIODO} mascarar={naoMascara} onAlterado={onAlterado} />)
    await waitFor(() => expect(screen.getByTestId(`receita-manual-candidato-${cand(1).token}-distinto`)).toBeInTheDocument())
    expect(m.decidir).not.toHaveBeenCalled() // nenhuma decisão automática ao carregar

    await user.click(screen.getByTestId(`receita-manual-candidato-${cand(1).token}-distinto`))
    await waitFor(() => expect(m.decidir).toHaveBeenCalledTimes(1))
    const enviado = m.decidir.mock.calls[0]![0] as Record<string, unknown>
    expect(Object.keys(enviado).sort()).toEqual(['candidato', 'chave', 'decisao', 'solicitacao'])
    expect(enviado).toMatchObject({ chave: 'chave-receita-0001', candidato: cand(1).token, decisao: 'distinto' })
    await waitFor(() => expect(m.listar).toHaveBeenCalledTimes(2)) // releitura
    expect(onAlterado).toHaveBeenCalled()
    await waitFor(() => expect(screen.getByTestId(`receita-manual-candidato-${cand(1).token}-decisao`)).toHaveTextContent('fato distinto'))
    expect(screen.getByTestId(`receita-manual-candidato-${cand(2).token}-vincular`)).toBeInTheDocument() // o outro segue pendente
  })

  it('vincular e desfazer decisão chamam os canais certos; falha do servidor mostra o motivo e ainda relê o estado', async () => {
    const m = api([[pendente([cand(1, { decisao: 'vinculado' })])]], {
      desfazer: vi.fn().mockResolvedValue({ ok: false, motivo: 'decisao-inexistente' }),
      decidir: vi.fn().mockResolvedValue({ ok: false, motivo: 'candidato-ja-vinculado' })
    })
    const user = userEvent.setup()
    render(<ReceitasManuais periodo={PERIODO} mascarar={naoMascara} onAlterado={vi.fn()} />)
    await waitFor(() => expect(screen.getByTestId(`receita-manual-candidato-${cand(1).token}-desfazer`)).toBeInTheDocument())
    await user.click(screen.getByTestId(`receita-manual-candidato-${cand(1).token}-desfazer`))
    await waitFor(() => expect(m.desfazer).toHaveBeenCalledWith({ chave: 'chave-receita-0001', candidato: cand(1).token }))
    await waitFor(() => expect(screen.getByTestId('receitas-manuais-aviso')).toHaveTextContent('Não há decisão a desfazer'))
    expect(m.listar.mock.calls.length).toBeGreaterThanOrEqual(2)
  })
})

describe('ReceitasManuais — cadastro, edição, cancelamento e histórico', () => {
  it('cadastrar: chave opaca gerada no renderer, valor como TEXTO (sem cálculo), depois releitura', async () => {
    const m = api([[], [receita()]])
    const onAlterado = vi.fn()
    const user = userEvent.setup()
    render(<ReceitasManuais periodo={PERIODO} mascarar={naoMascara} onAlterado={onAlterado} />)
    await waitFor(() => expect(screen.getByTestId('receitas-manuais-nova')).toBeInTheDocument())
    await user.click(screen.getByTestId('receitas-manuais-nova'))
    await user.type(screen.getByTestId('receita-manual-campo-descricao'), 'Aluguel de maio')
    await user.type(screen.getByTestId('receita-manual-campo-valor'), '1.234,56')
    await user.clear(screen.getByTestId('receita-manual-campo-subcategoria'))
    await user.type(screen.getByTestId('receita-manual-campo-subcategoria'), 'Salário')
    await user.click(screen.getByTestId('receita-manual-salvar'))
    await waitFor(() => expect(m.cadastrar).toHaveBeenCalledTimes(1))
    const enviado = m.cadastrar.mock.calls[0]![0] as Record<string, unknown>
    expect(enviado).toMatchObject({ descricao: 'Aluguel de maio', valor: '1.234,56', data: '2026-05-01', categoria: 'Receitas', subcategoria: 'Salário' })
    expect(typeof enviado['chave']).toBe('string')
    expect((enviado['chave'] as string).length).toBeGreaterThanOrEqual(8)
    await waitFor(() => expect(screen.getByTestId('receita-manual-chave-receita-0001')).toBeInTheDocument())
    expect(onAlterado).toHaveBeenCalled()
    expect(screen.queryByTestId('receita-manual-form')).not.toBeInTheDocument()
  })

  it('valor inválido: o servidor recusa, o formulário permanece e o aviso é claro', async () => {
    api([[]], { cadastrar: vi.fn().mockResolvedValue({ ok: false, motivo: 'campo-invalido', campo: 'valor' }) })
    const user = userEvent.setup()
    render(<ReceitasManuais periodo={PERIODO} mascarar={naoMascara} onAlterado={vi.fn()} />)
    await waitFor(() => expect(screen.getByTestId('receitas-manuais-nova')).toBeInTheDocument())
    await user.click(screen.getByTestId('receitas-manuais-nova'))
    await user.type(screen.getByTestId('receita-manual-campo-descricao'), 'x')
    await user.type(screen.getByTestId('receita-manual-campo-valor'), 'abc')
    await user.click(screen.getByTestId('receita-manual-salvar'))
    await waitFor(() => expect(screen.getByTestId('receitas-manuais-aviso')).toHaveTextContent('Confira os campos'))
    expect(screen.getByTestId('receita-manual-form')).toBeInTheDocument()
  })

  it('editar envia a versão vista; cancelar exige confirmação; histórico mostra valor mascarado', async () => {
    const r = receita({ versao: 3, historico: [{ rotulo: 'valor', anterior: '10.10', novo: '20.00', dinheiro: true, motivo: null, quando: '2026-06-02T09:30:00.000Z' }] })
    const m = api([[r]])
    const user = userEvent.setup()
    render(<ReceitasManuais periodo={PERIODO} mascarar={mascara} onAlterado={vi.fn()} />)
    await waitFor(() => expect(screen.getByTestId('receita-manual-chave-receita-0001-editar')).toBeInTheDocument())

    await user.click(screen.getByTestId('receita-manual-chave-receita-0001-editar'))
    expect((screen.getByTestId('receita-manual-campo-valor') as HTMLInputElement).value).toBe('10,10') // valor original do DTO (só troca do ponto pela vírgula)
    await user.clear(screen.getByTestId('receita-manual-campo-descricao'))
    await user.type(screen.getByTestId('receita-manual-campo-descricao'), 'Corrigida')
    await user.click(screen.getByTestId('receita-manual-salvar'))
    await waitFor(() => expect(m.editar).toHaveBeenCalledWith(expect.objectContaining({ chave: 'chave-receita-0001', versaoEsperada: 3, descricao: 'Corrigida' })))

    await user.click(screen.getByTestId('receita-manual-chave-receita-0001-cancelar'))
    expect(m.cancelar).not.toHaveBeenCalled() // pede confirmação
    await user.click(screen.getByTestId('receita-manual-chave-receita-0001-confirmar-cancelamento'))
    await waitFor(() => expect(m.cancelar).toHaveBeenCalledWith({ chave: 'chave-receita-0001', versaoEsperada: 3 }))

    await user.click(screen.getByTestId('receita-manual-chave-receita-0001-historico-toggle'))
    const h = screen.getByTestId('receita-manual-chave-receita-0001-historico')
    expect(h).toHaveTextContent('Valor alterado')
    expect(h).toHaveTextContent('••••••')
    expect(h).not.toHaveTextContent('20,00')
  })
})
