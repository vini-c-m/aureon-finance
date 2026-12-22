// @vitest-environment jsdom
import { describe, expect, it, vi, beforeEach } from 'vitest'
import { render, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { MeusProventos } from './MeusProventos'
import type { PeriodosRendasRecebidasIpc, RendasRecebidasMensalIpc } from '../../../application/ipc-contract'

/**
 * Meus Proventos — consome SÓ `window.aureon.rendasRecebidas`. O
 * renderer apresenta DTOs prontos: os testes usam totais deliberadamente
 * "incoerentes" com as linhas para provar que nada é recalculado no frontend.
 * Fixtures 100% sintéticas.
 */

type Mensal = Extract<RendasRecebidasMensalIpc, { estado: 'disponivel' }>

const MAIO = { ano: 2026, mes: 5 }
const ABRIL = { ano: 2026, mes: 4 }

function mensalBase(sobras: Partial<Mensal> = {}): Mensal {
  return {
    estado: 'disponivel',
    periodo: MAIO,
    totalRecebido: '999.99', // propositalmente ≠ soma das linhas: a UI nunca recalcula
    gruposContemplados: ['Dividendos', 'RendimentosFii'],
    quantidade: 4,
    cobertura: { estado: 'completa', contasConhecidas: 1, contasComCoberturaCompleta: 1 },
    processamentoDesatualizado: false,
    porGrupo: [
      {
        grupo: 'Dividendos',
        total: '700.00',
        quantidade: 3,
        porNatureza: [
          { natureza: 'Dividendo', total: '400.00', quantidade: 2 },
          { natureza: 'JurosSobreCapital', total: '300.00', quantidade: 1 }
        ]
      },
      { grupo: 'RendimentosFii', total: '299.99', quantidade: 1, porNatureza: [{ natureza: 'RendimentoFii', total: '299.99', quantidade: 1 }] }
    ],
    porAtivo: [
      { ativo: { tipo: 'ticker', ticker: 'TEST3' }, total: '700.00', quantidade: 3, porNatureza: [{ natureza: 'Dividendo', total: '400.00', quantidade: 2 }, { natureza: 'JurosSobreCapital', total: '300.00', quantidade: 1 }] },
      { ativo: { tipo: 'sem-ticker', identificacao: 'RENDIMENTO - FUNDO SINTETICO FII - CETIP' }, total: '299.99', quantidade: 1, porNatureza: [{ natureza: 'RendimentoFii', total: '299.99', quantidade: 1 }] }
    ],
    rendas: [
      { dataCredito: '2026-05-02', natureza: 'Dividendo', grupo: 'Dividendos', ativo: { tipo: 'ticker', ticker: 'TEST3' }, valor: '100.00', descricaoOriginal: 'x', processamentoDesatualizado: false },
      { dataCredito: '2026-05-03', natureza: 'JurosSobreCapital', grupo: 'Dividendos', ativo: { tipo: 'ticker', ticker: 'TEST3' }, valor: '300.00', descricaoOriginal: 'x', processamentoDesatualizado: false },
      { dataCredito: '2026-05-04', natureza: 'Dividendo', grupo: 'Dividendos', ativo: { tipo: 'ticker', ticker: 'TEST3' }, valor: '300.00', descricaoOriginal: 'x', processamentoDesatualizado: false },
      { dataCredito: '2026-05-15', natureza: 'RendimentoFii', grupo: 'RendimentosFii', ativo: { tipo: 'sem-ticker', identificacao: 'RENDIMENTO - FUNDO SINTETICO FII - CETIP' }, valor: '299.99', descricaoOriginal: 'y', processamentoDesatualizado: false }
    ],
    periodosDisponiveis: [ABRIL, MAIO],
    ...sobras
  }
}

const PERIODOS: PeriodosRendasRecebidasIpc = { estado: 'disponivel', periodos: [ABRIL, MAIO], processamentoDesatualizado: false }

function mockar(opcoes: { periodos?: PeriodosRendasRecebidasIpc | Error; mensal?: RendasRecebidasMensalIpc | ((p: { ano: number; mes: number }) => RendasRecebidasMensalIpc) | Error } = {}) {
  const periodosDisponiveis = vi.fn().mockImplementation(async () => {
    const p = opcoes.periodos ?? PERIODOS
    if (p instanceof Error) throw p
    return p
  })
  const mensal = vi.fn().mockImplementation(async (periodo: { ano: number; mes: number }) => {
    const m = opcoes.mensal ?? mensalBase()
    if (m instanceof Error) throw m
    return typeof m === 'function' ? m(periodo) : m
  })
  const listarReceitas = vi.fn().mockRejectedValue(new Error('legado nunca deve ser chamado por Meus Proventos'))
  ;(window as unknown as { aureon: unknown }).aureon = {
    rendasRecebidas: { periodosDisponiveis, mensal },
    patrimonio: { listarReceitas }
  }
  return { periodosDisponiveis, mensal, listarReceitas }
}

beforeEach(() => {
  mockar()
})

async function abrir() {
  render(<MeusProventos />)
  await waitFor(() => expect(screen.getByTestId('meus-proventos-resumo')).toBeInTheDocument())
}

describe('MeusProventos — fonte e wiring', () => {
  it('o aviso do próprio resultado mensal acompanha o valor mesmo se a lista de períodos foi lida antes do conflito', async () => {
    mockar({ mensal: mensalBase({ coberturaBtg: { estado: 'parcial', contasSuspensas: ['Conta BTG 1'] } }) })
    await abrir()
    expect(screen.getByTestId('btg-cobertura-parcial')).toBeVisible()
    expect(screen.getByTestId('btg-cobertura-parcial')).toHaveTextContent('não são uma consolidação completa')
    expect(screen.getByTestId('meus-proventos-total')).toHaveTextContent('999,99')
  })
  it('consome só rendasRecebidas (nunca patrimonio.listarReceitas / Valores em Trânsito) e abre no último período disponível', async () => {
    const { periodosDisponiveis, mensal, listarReceitas } = mockar()
    await abrir()
    expect(periodosDisponiveis).toHaveBeenCalledTimes(1)
    expect(mensal).toHaveBeenCalledWith(MAIO)
    expect(listarReceitas).not.toHaveBeenCalled()
    expect(screen.getByRole('heading', { name: 'Meus Proventos' })).toBeInTheDocument()
  })

  it('o seletor oferece SÓ os períodos entregues pela aplicação (nenhum mês fabricado) e a troca de mês consulta o backend', async () => {
    const { mensal } = mockar({
      mensal: (p) => mensalBase({ periodo: p, totalRecebido: p.mes === 4 ? '11.11' : '22.22', porGrupo: [], porAtivo: [], rendas: [], quantidade: 1 })
    })
    await abrir()
    const seletor = screen.getByTestId('meus-proventos-seletor-periodo') as HTMLSelectElement
    expect([...seletor.options].map((o) => o.textContent)).toEqual(['Abril de 2026', 'Maio de 2026'])
    expect(screen.getByTestId('meus-proventos-total')).toHaveTextContent('22,22')

    await userEvent.selectOptions(seletor, '2026-4')
    await waitFor(() => expect(screen.getByTestId('meus-proventos-total')).toHaveTextContent('11,11'))
    expect(mensal).toHaveBeenLastCalledWith(ABRIL)
  })
})

describe('MeusProventos — resumo, escopo e nenhum cálculo no renderer', () => {
  it('mostra exatamente os totais do DTO (mesmo "incoerentes" com as linhas) e comunica os grupos contemplados sem sugerir renda total', async () => {
    await abrir()
    expect(screen.getByTestId('meus-proventos-total')).toHaveTextContent('999,99')
    expect(screen.getByTestId('meus-proventos-grupo-Dividendos-total')).toHaveTextContent('700,00')
    expect(screen.getByTestId('meus-proventos-grupo-RendimentosFii-total')).toHaveTextContent('299,99')
    const escopo = screen.getByTestId('meus-proventos-aviso-escopo').textContent ?? ''
    expect(escopo).toMatch(/Dividendos \(inclui JCP\) e Rendimentos de FIIs/)
    expect(escopo).toMatch(/aluguel de ações.*ainda não estão incluídos/)
    expect(screen.getByTestId('meus-proventos-resumo').textContent).toMatch(/Total recebido — Dividendos \(inclui JCP\) e Rendimentos de FIIs/)
    expect(document.body.textContent).not.toMatch(/renda total|toda a renda|total de investimentos/i)
  })

  it('grupo contemplado parcial (só Dividendos) muda o rótulo do total', async () => {
    mockar({ mensal: mensalBase({ gruposContemplados: ['Dividendos'] }) })
    await abrir()
    expect(screen.getByTestId('meus-proventos-resumo').textContent).toMatch(/Total recebido — Dividendos \(inclui JCP\)/)
    expect(screen.getByTestId('meus-proventos-resumo').textContent).not.toMatch(/FIIs\)?\s*$/)
  })
})

describe('MeusProventos — por tipo, por ativo e drill-down', () => {
  it('Dividendos agrupa Dividendo + JCP, e a natureza JCP continua identificável no detalhe', async () => {
    await abrir()
    const grupo = screen.getByTestId('meus-proventos-grupo-Dividendos')
    expect(within(grupo).getByTestId('meus-proventos-grupo-Dividendos-natureza-Dividendo')).toHaveTextContent('Dividendo')
    expect(within(grupo).getByTestId('meus-proventos-grupo-Dividendos-natureza-JurosSobreCapital')).toHaveTextContent(/JCP/)
    expect(within(grupo).getByTestId('meus-proventos-grupo-Dividendos-natureza-JurosSobreCapital')).toHaveTextContent('300,00')
    // FII separado
    expect(within(screen.getByTestId('meus-proventos-grupo-RendimentosFii')).getByTestId('meus-proventos-grupo-RendimentosFii-natureza-RendimentoFii')).toHaveTextContent('Rendimento de FII')
    // lançamento individual mantém a natureza original
    expect(screen.getByTestId('meus-proventos-lancamentos-lista').textContent).toMatch(/JCP \(juros sobre capital próprio\)/)
  })

  it('ativo com ticker usa o ticker; ativo sem ticker mostra a identificação textual do backend, sem inferência', async () => {
    await abrir()
    const lista = screen.getByTestId('meus-proventos-ativos-lista')
    expect(within(lista).getByTestId('meus-proventos-ativo-ticker:TEST3')).toHaveTextContent('TEST3')
    const semTicker = within(lista).getByTestId('meus-proventos-ativo-texto:RENDIMENTO - FUNDO SINTETICO FII - CETIP')
    expect(semTicker).toHaveTextContent('RENDIMENTO - FUNDO SINTETICO FII - CETIP')
    expect(semTicker).toHaveTextContent(/Sem ticker informado pela fonte/)
  })

  it('nome e meta de cada ativo trazem o texto completo no title (a coluna estreita trunca com reticências)', async () => {
    await abrir()
    const lista = screen.getByTestId('meus-proventos-ativos-lista')
    const semTicker = within(lista).getByTestId('meus-proventos-ativo-texto:RENDIMENTO - FUNDO SINTETICO FII - CETIP')
    const nome = semTicker.querySelector('.patrimonio__linha-nome')!
    const meta = semTicker.querySelector('.patrimonio__linha-meta')!
    expect(nome).toHaveAttribute('title', 'RENDIMENTO - FUNDO SINTETICO FII - CETIP')
    expect(meta).toHaveAttribute('title', meta.textContent ?? '')
    expect(meta.getAttribute('title')).toMatch(/^Sem ticker informado pela fonte • 1 lançamento$/)
    const comTicker = within(lista).getByTestId('meus-proventos-ativo-ticker:TEST3')
    expect(comTicker.querySelector('.patrimonio__linha-nome')).toHaveAttribute('title', 'TEST3')
    expect(comTicker.querySelector('.patrimonio__linha-meta')!.getAttribute('title')).not.toMatch(/Sem ticker/)
  })

  it('selecionar um ativo mostra quanto ele recebeu no período e filtra os lançamentos; voltar restaura', async () => {
    await abrir()
    await userEvent.click(screen.getByTestId('meus-proventos-ativo-ticker:TEST3-selecionar'))
    expect(screen.getByTestId('meus-proventos-ativo-selecionado')).toHaveTextContent('TEST3 recebeu')
    expect(screen.getByTestId('meus-proventos-ativo-selecionado-total')).toHaveTextContent('700,00')
    expect(screen.getByTestId('meus-proventos-ativo-selecionado-natureza-JurosSobreCapital')).toHaveTextContent('300,00')
    expect(within(screen.getByTestId('meus-proventos-lancamentos-lista')).getAllByRole('listitem')).toHaveLength(3)

    await userEvent.click(screen.getByTestId('meus-proventos-ativo-ticker:TEST3-selecionar'))
    expect(screen.queryByTestId('meus-proventos-ativo-selecionado')).not.toBeInTheDocument()
    expect(within(screen.getByTestId('meus-proventos-lancamentos-lista')).getAllByRole('listitem')).toHaveLength(4)

    await userEvent.click(screen.getByTestId('meus-proventos-ativo-texto:RENDIMENTO - FUNDO SINTETICO FII - CETIP-selecionar'))
    expect(screen.getByTestId('meus-proventos-ativo-selecionado-total')).toHaveTextContent('299,99')
  })

  it('lançamentos mostram só data, ativo, natureza e valor do DTO (sem descrição bruta, sem identificador interno)', async () => {
    await abrir()
    const primeiro = screen.getByTestId('meus-proventos-lancamento-0')
    expect(primeiro).toHaveTextContent('02/05/2026')
    expect(primeiro).toHaveTextContent('TEST3')
    expect(primeiro).toHaveTextContent('Dividendo')
    expect(primeiro).toHaveTextContent('100,00')
  })
})

describe('MeusProventos — estados distintos', () => {
  it('zero legítimo (cobertura completa, sem crédito) é um estado próprio e explicado', async () => {
    mockar({ mensal: mensalBase({ totalRecebido: '0.00', quantidade: 0, porGrupo: [], porAtivo: [], rendas: [] }) })
    render(<MeusProventos />)
    await waitFor(() => expect(screen.getByTestId('meus-proventos-zero-legitimo')).toBeInTheDocument())
    expect(screen.getByTestId('meus-proventos-zero-legitimo')).toHaveTextContent(/cobrem o mês inteiro/)
    expect(screen.getByTestId('meus-proventos-zero-legitimo')).toHaveTextContent('R$ 0,00')
  })

  it('cobertura parcial COM dados: aviso não destrutivo e valores continuam visíveis', async () => {
    mockar({ mensal: mensalBase({ cobertura: { estado: 'parcial', contasConhecidas: 2, contasComCoberturaCompleta: 1 } }) })
    await abrir()
    expect(screen.getByTestId('meus-proventos-cobertura-parcial')).toHaveTextContent('1 de 2 contas')
    expect(screen.getByTestId('meus-proventos-total')).toBeInTheDocument()
  })

  it('ausência por cobertura parcial sem renda e fora da cobertura: mensagens distintas, nunca R$ 0,00', async () => {
    mockar({ mensal: { estado: 'ausente', motivo: 'sem-renda-com-cobertura-parcial', periodo: MAIO, periodosDisponiveis: [MAIO] } })
    render(<MeusProventos />)
    await waitFor(() => expect(screen.getByTestId('meus-proventos-ausente-mes')).toBeInTheDocument())
    expect(screen.getByTestId('meus-proventos-ausente-motivo')).toHaveTextContent(/não cobrem o mês inteiro/)
    expect(screen.queryByTestId('meus-proventos-zero-legitimo')).not.toBeInTheDocument()
    expect(document.body.textContent).not.toMatch(/R\$ 0,00/)
  })

  it('ausência fora da cobertura', async () => {
    mockar({ mensal: { estado: 'ausente', motivo: 'periodo-fora-da-cobertura', periodo: MAIO, periodosDisponiveis: [MAIO] } })
    render(<MeusProventos />)
    await waitFor(() => expect(screen.getByTestId('meus-proventos-ausente-motivo')).toHaveTextContent(/não cobrem Maio de 2026/))
  })

  it('sem extrato importado e sem créditos identificados são estados próprios', async () => {
    mockar({ periodos: { estado: 'ausente', periodos: [] } })
    const { unmount } = render(<MeusProventos />)
    await waitFor(() => expect(screen.getByTestId('meus-proventos-ausente')).toBeInTheDocument())
    unmount()
    mockar({ periodos: { estado: 'disponivel', periodos: [], processamentoDesatualizado: false } })
    render(<MeusProventos />)
    await waitFor(() => expect(screen.getByTestId('meus-proventos-sem-creditos')).toBeInTheDocument())
  })

  it('identidade da conta bloqueada: mensagem compreensível, nenhum valor, sem detalhes de chave/HMAC, nunca lista vazia nem R$ 0,00', async () => {
    const { mensal } = mockar({ periodos: { estado: 'identidade-bloqueada', motivo: 'sem-referencia' } })
    render(<MeusProventos />)
    await waitFor(() => expect(screen.getByTestId('meus-proventos-identidade-bloqueada')).toBeInTheDocument())
    expect(mensal).not.toHaveBeenCalled()
    const texto = document.body.textContent ?? ''
    expect(texto).toMatch(/Não foi possível exibir seus proventos/)
    expect(texto).not.toMatch(/R\$|chave|hmac|sem-referencia|bloqueado/i)
    expect(screen.queryByTestId('meus-proventos-zero-legitimo')).not.toBeInTheDocument()
    expect(screen.queryByTestId('meus-proventos-sem-creditos')).not.toBeInTheDocument()
  })

  it('identidade bloqueada detectada só na consulta do mês também vira o mesmo estado', async () => {
    mockar({ mensal: { estado: 'identidade-bloqueada', motivo: 'bloqueado' } })
    render(<MeusProventos />)
    await waitFor(() => expect(screen.getByTestId('meus-proventos-identidade-bloqueada')).toBeInTheDocument())
    expect(screen.queryByTestId('meus-proventos-total')).not.toBeInTheDocument()
  })

  it('erro técnico (rejeição de IPC) é um estado próprio, distinto de ausência e de bloqueio', async () => {
    mockar({ periodos: new Error('falha técnica') })
    render(<MeusProventos />)
    await waitFor(() => expect(screen.getByTestId('meus-proventos-erro')).toBeInTheDocument())
    expect(screen.queryByTestId('meus-proventos-identidade-bloqueada')).not.toBeInTheDocument()
    expect(screen.queryByTestId('meus-proventos-ausente')).not.toBeInTheDocument()
    expect(document.body.textContent).not.toMatch(/falha técnica|R\$ 0,00/)

    mockar({ mensal: new Error('falha no mês') })
    render(<MeusProventos />)
    await waitFor(() => expect(screen.getAllByTestId('meus-proventos-erro').length).toBeGreaterThan(0))
  })

  it('processamento desatualizado é sinalizado de forma não destrutiva (valores continuam visíveis)', async () => {
    mockar({ mensal: mensalBase({ processamentoDesatualizado: true }) })
    await abrir()
    expect(screen.getByTestId('meus-proventos-aviso-desatualizado')).toHaveTextContent(/precisam ser atualizados/)
    expect(screen.getByTestId('meus-proventos-total')).toBeInTheDocument()
  })
})

describe('MeusProventos — nada interno nem titularidade na tela', () => {
  it('não expõe hash, HMAC, conta interna, Valores em Trânsito nem titular', async () => {
    await abrir()
    const texto = document.body.textContent ?? ''
    expect(texto).not.toMatch(/hmac|contaId|documentoFisico|hash|em trânsito|titular|Eduardo|Ines|Consolidado \|/i)
  })
})

describe('MeusProventos — Ver detalhes', () => {
  it('abre a tabela por tipo com os totais do DTO e a cobertura, sem recalcular nada', async () => {
    mockar()
    await abrir()
    expect(screen.queryByTestId('meus-proventos-detalhes-tabela')).toBeNull()
    await userEvent.click(screen.getByRole('button', { name: 'Ver detalhes' }))
    const tabela = screen.getByTestId('meus-proventos-detalhes-tabela')
    expect(tabela).toHaveTextContent('700,00')
    expect(tabela).toHaveTextContent('299,99')
    expect(tabela).toHaveTextContent(/cobertura dos extratos/i)
    expect(tabela.textContent).not.toMatch(/999,99/) // o total do DTO não é refeito somando as linhas
  })
})

describe('MeusProventos — conflito de vigência (QA-BTG-01)', () => {
  it('com conflito tocando o mês, avisa que o mês NÃO está completo e aponta Pendências', async () => {
    mockar({ mensal: mensalBase({ cobertura: { estado: 'parcial', contasConhecidas: 1, contasComCoberturaCompleta: 1, conflitoVigencia: true } }) })
    await abrir()
    const aviso = screen.getByTestId('meus-proventos-conflito-vigencia')
    expect(aviso).toHaveTextContent(/conflito de versão/i)
    expect(aviso).toHaveTextContent(/NÃO está completo/)
    expect(aviso).toHaveTextContent(/Pendências/)
  })

  it('sem crédito vigente e com conflito: ausente com explicação própria, nunca "não houve proventos"', async () => {
    mockar({ mensal: { estado: 'ausente', motivo: 'conflito-de-vigencia', periodo: MAIO, periodosDisponiveis: [MAIO] } })
    render(<MeusProventos />)
    const motivo = await screen.findByTestId('meus-proventos-ausente-motivo')
    expect(motivo).toHaveTextContent(/conflito de versão/i)
    expect(motivo).toHaveTextContent(/Isto não significa que não houve proventos/)
  })

  it('sem conflito nenhum aviso de conflito é exibido', async () => {
    mockar()
    await abrir()
    expect(screen.queryByTestId('meus-proventos-conflito-vigencia')).toBeNull()
  })

  it('sem nenhum crédito vigente mas com conflito: mostra incompletude e conflito, nunca "nenhum provento identificado"', async () => {
    mockar({ periodos: { estado: 'disponivel', periodos: [], processamentoDesatualizado: false, conflitoVigencia: true } })
    render(<MeusProventos />)
    const bloco = await screen.findByTestId('meus-proventos-conflito-sem-vigente')
    expect(bloco).toHaveTextContent(/em conflito de versão/i)
    expect(bloco).toHaveTextContent(/Isto não significa que não houve proventos/)
    expect(bloco).toHaveTextContent(/Pendências/)
    expect(screen.queryByTestId('meus-proventos-sem-creditos')).toBeNull()
  })

  it('sem conflito e sem créditos: mantém a mensagem original', async () => {
    mockar({ periodos: { estado: 'disponivel', periodos: [], processamentoDesatualizado: false } })
    render(<MeusProventos />)
    expect(await screen.findByTestId('meus-proventos-sem-creditos')).toBeTruthy()
  })
})

describe('MeusProventos: nenhum crédito × aguardando qualificação × indisponível', () => {
  const SEM_PERIODOS: PeriodosRendasRecebidasIpc = { estado: 'disponivel', periodos: [], processamentoDesatualizado: false }
  function comQualificacao(pendenciasQualificacao: () => Promise<unknown>) {
    mockar({ periodos: SEM_PERIODOS })
    const aureon = (window as unknown as { aureon: { rendasRecebidas: Record<string, unknown> } }).aureon
    aureon.rendasRecebidas.pendenciasQualificacao = pendenciasQualificacao
  }

  it('crédito identificado aguardando qualificação: não afirma que os extratos não trazem créditos', async () => {
    comQualificacao(async () => ({ estado: 'ok', pendentes: [{ ref: 'a' }] }))
    render(<MeusProventos />)
    const texto = await screen.findByTestId('meus-proventos-aguardando-qualificacao')
    expect(texto).toHaveTextContent(/1 crédito de JCP identificado.*aguardando a sua qualificação/)
    expect(screen.getByTestId('meus-proventos-sem-creditos')).toHaveAttribute('data-estado', 'aguardando-qualificacao')
    expect(document.body.textContent).not.toMatch(/não trazem créditos/)
  })

  it('nenhuma pendência de qualificação: mantém "nenhum crédito identificado"', async () => {
    comQualificacao(async () => ({ estado: 'ok', pendentes: [] }))
    render(<MeusProventos />)
    await waitFor(() => expect(screen.getByTestId('meus-proventos-sem-creditos')).toHaveAttribute('data-estado', 'nenhum-credito'))
    expect(document.body.textContent).toMatch(/não trazem créditos de dividendos, JCP, rendimentos de FIIs ou rendimentos de ações/)
  })

  it('leitura da qualificação indisponível: não afirma ausência', async () => {
    comQualificacao(async () => { throw new Error('falha') })
    render(<MeusProventos />)
    expect(await screen.findByTestId('meus-proventos-qualificacao-indisponivel')).toHaveTextContent(/Isso não significa que não haja/)
    expect(document.body.textContent).not.toMatch(/não trazem créditos/)
  })
})

describe('MeusProventos — medidor de contas', () => {
  it('um segmento por conta conhecida, cheio só para as contas com o mês inteiro', async () => {
    mockar({ mensal: mensalBase({ cobertura: { estado: 'parcial', contasConhecidas: 2, contasComCoberturaCompleta: 1 } }) })
    await abrir()
    const aviso = screen.getByTestId('meus-proventos-cobertura-parcial')
    expect(aviso.querySelectorAll('.pr-medidor__seg')).toHaveLength(2)
    expect(aviso.querySelectorAll('.pr-medidor__seg--cheio')).toHaveLength(1)
    expect(aviso).toHaveTextContent('O total pode estar incompleto')
  })
})
