// @vitest-environment jsdom
import { describe, expect, it, vi, beforeEach } from 'vitest'
import { render, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { Performance } from './Performance'
import type {
  FundoInformadoIpc,
  GrupoRetornoInformadoIpc,
  PosicaoIpc,
  RendasRecebidasMensalIpc,
  ResultadoRealizadoMensalIpc,
  RetornoInformadoIpc,
  ValoresFundoInformadoIpc
} from '../../../application/ipc-contract'

/**
 * Performance (A-FINAL) — o renderer só recorta e formata DTOs prontos. Os totais
 * dos mocks são deliberadamente "incoerentes" entre leituras para provar que nada
 * é somado/recalculado no frontend. Fixtures 100% sintéticas.
 */

const MAR = { ano: 2026, mes: 3 }
const ABR = { ano: 2026, mes: 4 }

function valores(sobras: Partial<ValoresFundoInformadoIpc> = {}): ValoresFundoInformadoIpc {
  return {
    mes: { fundo: 1.09, benchmark: 1.05 },
    ano: { fundo: 4.66, benchmark: 4.54 },
    dozeMeses: { fundo: 15.42, benchmark: 14.83 },
    posicao: { saldoAnterior: '1000.00', variacaoNominal: '12.50', saldoLiquido: '1010.00', dataReferencia: '2026-04-30' },
    aplicacoesLiquidas: null,
    resgatesLiquidos: '200.00',
    ...sobras
  }
}

function fundo(nome: string, sobras: Partial<FundoInformadoIpc> = {}): FundoInformadoIpc {
  return { nomeFundo: nome, benchmark: 'CDI', divergente: false, valores: valores(), porEmissao: [], ...sobras }
}

function grupo(competencia: string, origem: string, fundos: FundoInformadoIpc[], sobras: Partial<GrupoRetornoInformadoIpc> = {}): GrupoRetornoInformadoIpc {
  return {
    origemId: `origem-${origem}`,
    contaMascarada: '•••223',
    competencia,
    periodoInicio: `${competencia}-01`,
    periodoFim: `${competencia}-30`,
    emissoes: [{ emitidoEm: `${competencia}-30 09:00` }],
    fundos,
    ...sobras
  }
}

const POSICAO_ATIVO = (id: number, ativo: string): PosicaoIpc =>
  ({
    id,
    ativo,
    codigoAtivo: null,
    quantidade: null,
    precoFechamento: null,
    precoMedio: null,
    saldoBruto: '1500.00',
    classeAtivo: null,
    valorAplicado: '1000.00',
    percentualAlocacao: null,
    dataPosicao: null,
    titular: null,
    ganho: '500.00',
    percentualGanho: 50,
    periodoAno: 2026,
    periodoMes: 4,
    aindaSemPeriodoResolvido: false
  }) as unknown as PosicaoIpc

const RESULTADO = (periodo: { ano: number; mes: number }, liquido: string, ops: number): ResultadoRealizadoMensalIpc =>
  ({
    vigente: true,
    periodo,
    resultadoLiquido: liquido,
    ganhosRealizados: liquido,
    perdasRealizadas: '0.00',
    quantidadeOperacoesGanho: ops,
    quantidadeOperacoesPerda: 0,
    quantidadeOperacoesZero: 0,
    quantidadeTotalOperacoes: ops,
    distribuicaoPorTipo: [],
    operacoes: []
  }) as ResultadoRealizadoMensalIpc

const PROVENTOS = (periodo: { ano: number; mes: number }, total: string): RendasRecebidasMensalIpc => ({
  estado: 'disponivel',
  periodo,
  totalRecebido: total,
  gruposContemplados: ['Dividendos', 'RendimentosFii'],
  quantidade: 3,
  cobertura: { estado: 'completa', contasConhecidas: 1, contasComCoberturaCompleta: 1 },
  processamentoDesatualizado: false,
  porGrupo: [{ grupo: 'Dividendos', total: '70.00', quantidade: 2, porNatureza: [] }],
  porAtivo: [],
  rendas: [],
  periodosDisponiveis: [MAR, ABR]
})

interface Mocks {
  informado?: RetornoInformadoIpc | Error
  posicoes?: PosicaoIpc[]
  periodosPatrimonio?: Array<{ ano: number; mes: number }>
  resultadoPeriodos?: { vigente: boolean; periodos: Array<{ ano: number; mes: number }> }
  proventosPeriodos?: unknown
}

function mockar(m: Mocks = {}) {
  const informado: RetornoInformadoIpc =
    m.informado instanceof Error
      ? ({} as RetornoInformadoIpc)
      : (m.informado ?? {
          estado: 'disponivel',
          grupos: [
            grupo('2026-04', 'a', [fundo('FUNDO ALFA'), fundo('FUNDO BETA', { benchmark: null, valores: valores({ mes: { fundo: 0.8, benchmark: null }, dozeMeses: { fundo: null, benchmark: null } }) })]),
            grupo('2026-04', 'b', [fundo('FUNDO GAMA')]),
            grupo('2026-03', 'b', [fundo('FUNDO GAMA')])
          ],
          xpRetornoSemPeriodo: { fundos: 2 }
        })
  const mensalResultado = vi.fn(async (p: { ano: number; mes: number }) => RESULTADO(p, p.mes === 4 ? '321.00' : '111.00', p.mes === 4 ? 5 : 2))
  const mensalRendas = vi.fn(async (p: { ano: number; mes: number }) => PROVENTOS(p, p.mes === 4 ? '99.99' : '88.88'))
  ;(window as unknown as { aureon: unknown }).aureon = {
    performance: { retornoInformado: m.informado instanceof Error ? vi.fn().mockRejectedValue(m.informado) : vi.fn().mockResolvedValue(informado) },
    patrimonio: {
      listarPosicoes: vi.fn().mockResolvedValue(m.posicoes ?? [POSICAO_ATIVO(1, 'ATIVO A'), POSICAO_ATIVO(2, 'ATIVO B')]),
      mesesDisponiveis: vi.fn().mockResolvedValue(m.periodosPatrimonio ?? [ABR])
    },
    resultadoRealizado: {
      periodosDisponiveis: vi.fn().mockResolvedValue(m.resultadoPeriodos ?? { vigente: true, periodos: [MAR, ABR] }),
      mensal: mensalResultado
    },
    rendasRecebidas: {
      periodosDisponiveis: vi.fn().mockResolvedValue(m.proventosPeriodos ?? { estado: 'disponivel', periodos: [MAR, ABR], processamentoDesatualizado: false }),
      mensal: mensalRendas
    }
  }
  return { mensalResultado, mensalRendas }
}

async function abrir(onNavigate = vi.fn()) {
  render(<Performance onNavigate={onNavigate} />)
  await waitFor(() => expect(screen.getByTestId('performance')).toBeInTheDocument())
  return onNavigate
}

beforeEach(() => {
  mockar()
})

describe('Performance — estrutura e independência das leituras', () => {
  it('mostra as quatro leituras independentes e nunca um total/rentabilidade consolidada', async () => {
    await abrir()
    const idx = screen.getByRole('navigation', { name: 'As quatro leituras' })
    for (const t of ['Informado', 'Acumulado', 'Realizado', 'Recebido']) expect(within(idx).getByText(t)).toBeInTheDocument()
    // "Minha Rentabilidade" só existe com escopo declarado (Fundos do BTG); nunca como total/da carteira.
    expect(screen.queryByText(/rentabilidade total|rentabilidade da carteira/i)).not.toBeInTheDocument()
    expect(screen.queryByText(/^minha rentabilidade(?! — fundos do btg)/i)).not.toBeInTheDocument()
    expect(screen.getByText(/não se somam/i)).toBeInTheDocument()
  })

  it('abre na competência mais recente e mostra valores prontos de cada leitura sem somá-los', async () => {
    await abrir()
    expect(screen.getByText(/Mostrando/)).toBeInTheDocument()
    expect(screen.getByTestId('performance-filtro-periodo')).toHaveTextContent('abr/2026')
    expect(screen.getByTestId('performance-resultado-total')).toHaveTextContent('321,00')
    expect(screen.getByTestId('performance-proventos-total')).toHaveTextContent('99,99')
    expect(screen.getAllByTestId('performance-ativo')).toHaveLength(2)
  })

  it('agrupa os fundos por conta documental (sem nome de titular) e mostra percentuais publicados fundo × benchmark', async () => {
    await abrir()
    const blocos = screen.getAllByTestId('performance-origem-bloco')
    expect(blocos).toHaveLength(2)
    for (const b of blocos) {
      expect(within(b).getByText('Conta •••223')).toBeInTheDocument()
      expect(b).toHaveTextContent('titular não comprovado')
    }
    expect(within(blocos[0]!).getAllByText('+4,66%').length).toBeGreaterThan(0) // janela padrão: ano
    expect(within(blocos[0]!).getAllByText('+4,54%').length).toBeGreaterThan(0) // benchmark
    expect(screen.queryByText(/alpha|excesso|diferença/i)).not.toBeInTheDocument()
  })
})

describe('Performance — estados excepcionais', () => {
  it('Diz o que falta ("índice de comparação"), sem chamar o retorno de parcial', async () => {
    await abrir()
    expect(screen.getByText(/Índice de comparação não informado/)).toBeInTheDocument()
    expect(screen.getByTestId('performance-idx-1')).toHaveTextContent('1 sem índice de comparação')
    expect(screen.getByTestId('performance-idx-1').textContent).not.toMatch(/parcial/i)
  })

  it('ausência: conta conhecida sem documento no mês → "Isso não indica posição zero"', async () => {
    mockar({
      informado: {
        estado: 'disponivel',
        grupos: [grupo('2026-04', 'a', [fundo('FUNDO ALFA')]), grupo('2026-03', 'a', [fundo('FUNDO ALFA')]), grupo('2026-03', 'b', [fundo('FUNDO GAMA')])],
        xpRetornoSemPeriodo: null
      }
    })
    await abrir()
    const ausencia = screen.getByTestId('performance-ausencia')
    expect(ausencia).toHaveTextContent('Sem documento BTG de abr/2026')
    expect(ausencia).toHaveTextContent('Isso não indica posição zero.')
    expect(screen.getByText(/1 sem documento/)).toBeInTheDocument()
  })

  it('XP: só "Retorno disponível · período não identificado", sem nenhum percentual', async () => {
    await abrir()
    const xp = screen.getByTestId('performance-xp')
    expect(xp).toHaveTextContent('Retorno disponível · período não identificado')
    expect(xp.textContent).not.toMatch(/%/)
    await userEvent.click(within(xp).getByRole('button', { name: 'detalhes' }))
    expect(xp).toHaveTextContent('O percentual não é exibido')
  })

  it('divergência: "Divergente entre documentos", "—" como retorno, sem vencedor, ambas emissões visíveis', async () => {
    const divergente = fundo('FUNDO ETA', {
      divergente: true,
      valores: null,
      porEmissao: [valores({ mes: { fundo: 1.1, benchmark: 1 } }), valores({ mes: { fundo: 1.4, benchmark: 1 }, posicao: { saldoAnterior: '1000.00', variacaoNominal: '40.00', saldoLiquido: '1090.00', dataReferencia: '2026-04-30' } })]
    })
    mockar({
      informado: {
        estado: 'disponivel',
        grupos: [
          grupo('2026-04', 'a', [divergente], {
            emissoes: [
              { emitidoEm: '2026-05-02 08:30' },
              { emitidoEm: '2026-05-05 09:00' }
            ]
          })
        ],
        xpRetornoSemPeriodo: null
      }
    })
    await abrir()
    const linha = screen.getByTestId('performance-fundo')
    expect(linha).toHaveTextContent('Divergente entre documentos')
    expect(linha).toHaveTextContent('sem retorno definitivo')
    expect(linha.textContent).not.toMatch(/\d+,\d+%/)
    expect(screen.getByTestId('performance-idx-1')).toHaveTextContent('1 divergente')

    await userEvent.click(linha)
    const div = screen.getByTestId('performance-divergencia')
    expect(div).toHaveTextContent('Nenhuma foi escolhida')
    const emissoes = within(div).getAllByTestId('performance-emissao')
    expect(emissoes[0]).toHaveTextContent('Emitido em 02/05/2026')
    expect(emissoes[0]).toHaveTextContent('+1,10% no mês')
    expect(emissoes[1]).toHaveTextContent('Emitido em 05/05/2026')
    expect(emissoes[1]).toHaveTextContent('+1,40% no mês')
    // sem saldo/aplicações/resgates definitivos: equação só aparece para valores definitivos
    expect(screen.queryByRole('group', { name: 'conferência do mês' })).not.toBeInTheDocument()
    expect(screen.getByRole('region', { name: /FUNDO ETA/ })).toHaveTextContent('não são mostrados como definitivos')
  })

  it('identidade bloqueada e ausência total são estados explícitos (nunca lista vazia/zero)', async () => {
    mockar({ informado: { estado: 'identidade-bloqueada', motivo: 'bloqueado' } })
    await abrir()
    expect(screen.getByTestId('performance-identidade-bloqueada')).toHaveTextContent('Isso não indica ausência de retorno')

    mockar({ informado: { estado: 'ausente' } })
    const { unmount } = render(<Performance onNavigate={vi.fn()} />)
    await waitFor(() => expect(screen.getAllByTestId('performance-sem-informado').length).toBeGreaterThan(0))
    unmount()
  })

  it('falha técnica do informado vira estado de erro próprio', async () => {
    mockar({ informado: new Error('x') })
    render(<Performance onNavigate={vi.fn()} />)
    expect(await screen.findByTestId('performance-erro')).toBeInTheDocument()
  })
})

describe('Performance — dossiê do fundo', () => {
  it('seleciona o fundo, mostra a conciliação publicada, a série e a origem sem CPF/conta completa', async () => {
    await abrir()
    await userEvent.click(screen.getAllByTestId('performance-fundo')[0]!)
    const eq = screen.getByRole('group', { name: 'conferência do mês' })
    expect(eq).toHaveTextContent('R$ 1.000,00')
    expect(eq).toHaveTextContent('R$ 200,00')
    expect(eq).toHaveTextContent('R$ 12,50')
    expect(eq).toHaveTextContent('R$ 1.010,00')
    // aplicações ausentes no documento → "—", nunca R$ 0,00
    expect(within(eq).getAllByText('—').length).toBeGreaterThan(0)
    expect(screen.getByRole('img', { name: 'retorno do mês em cada documento' })).toBeInTheDocument()

    await userEvent.click(screen.getByTestId('performance-origem-toggle'))
    const origem = screen.getByTestId('performance-origem')
    expect(origem).toHaveTextContent('Documento BTG de abr/2026')
    expect(origem).toHaveTextContent('conta •••223')
    expect(origem.textContent).not.toMatch(/\d{3}\.\d{3}\.\d{3}-\d{2}/)
  })
})

describe('Performance — filtros', () => {
  it('não existe filtro por titular: só a indicação estática "sem titular comprovado", e nenhuma leitura é esmaecida', async () => {
    await abrir()
    expect(screen.queryByTestId('performance-filtro-titular')).not.toBeInTheDocument()
    expect(screen.getByTestId('performance-sem-titular')).toHaveTextContent('sem titular comprovado')
    for (const id of ['performance-s2', 'performance-s3', 'performance-s4']) expect(screen.getByTestId(id)).not.toHaveTextContent('não recortado')
    expect(screen.getByTestId('performance-xp')).toBeInTheDocument()
    expect(document.body.textContent).not.toMatch(/Eduardo|Ines/i)
  })

  it('"×" remove o filtro e "Limpar seleção" só existe quando há filtro', async () => {
    await abrir()
    expect(screen.queryByTestId('performance-limpar')).not.toBeInTheDocument()
    await userEvent.click(screen.getByTestId('performance-filtro-janela'))
    await userEvent.click(within(screen.getByTestId('performance-gaveta')).getByRole('button', { name: '12 meses' }))
    expect(screen.getByTestId('performance-limpar')).toBeInTheDocument()
    await userEvent.click(screen.getByRole('button', { name: /remover/ }))
    expect(screen.queryByTestId('performance-limpar')).not.toBeInTheDocument()
  })

  it('trocar o período relê só o que existe naquele mês e "Ativos" sem documento nele vira estado explícito VERDADEIRO (nunca "sem mês declarado" quando o mês existe em outro documento)', async () => {
    await abrir()
    await userEvent.click(screen.getByTestId('performance-filtro-periodo'))
    await userEvent.click(within(screen.getByTestId('performance-gaveta')).getByRole('button', { name: 'mar/2026' }))
    expect(screen.getByTestId('performance-ativos-sem-competencia')).toHaveTextContent('Sem documento “Ativos” em mar/2026')
    expect(screen.getByTestId('performance-ativos-sem-competencia').textContent).not.toMatch(/mês declarado/i)
    expect(screen.getByTestId('performance-resultado-total')).toHaveTextContent('111,00')
    expect(screen.getByTestId('performance-proventos-total')).toHaveTextContent('88,88')
  })

  it('Com Ativos de março E de abril, cada mês mostra o ganho declarado do SEU documento (o último mês não é mais o único)', async () => {
    const marco = { ...POSICAO_ATIVO(3, 'ATIVO MARÇO'), periodoMes: 3, ganho: '70.00' } as unknown as PosicaoIpc
    mockar({ posicoes: [POSICAO_ATIVO(1, 'ATIVO A'), marco], periodosPatrimonio: [MAR, ABR] })
    await abrir()
    await userEvent.click(screen.getByTestId('performance-filtro-periodo'))
    await userEvent.click(within(screen.getByTestId('performance-gaveta')).getByRole('button', { name: 'mar/2026' }))
    expect(screen.queryByTestId('performance-ativos-sem-competencia')).not.toBeInTheDocument()
    expect(document.body.textContent).toContain('ATIVO MARÇO')
    expect(document.body.textContent).not.toContain('ATIVO A')
  })

  it('Sem nenhum Ativos em lugar algum, a mensagem é a de ausência (nada de "mês declarado")', async () => {
    mockar({ posicoes: [], periodosPatrimonio: [] })
    await abrir()
    expect(screen.queryByTestId('performance-ativos-sem-competencia')).not.toBeInTheDocument()
  })

  it('Conta com titular identificado pela Capa mostra o titular e a origem; conta sem vínculo continua "titular não comprovado"; o chip só aparece se alguma conta está sem titular', async () => {
    const g = (competencia: string, origem: string, conta: string, titular: string | null) =>
      grupo(competencia, origem, [fundo('FUNDO ALFA')], { contaMascarada: conta, titular, titularOrigem: titular ? 'identificado-pela-capa' : null })
    mockar({ informado: { estado: 'disponivel', grupos: [g('2026-04', 'a', '•••607', 'Titular Teste Um'), g('2026-04', 'b', '•••647', null)], xpRetornoSemPeriodo: null } as never })
    await abrir()
    const blocos = screen.getAllByTestId('performance-origem-bloco')
    const com = blocos.find((b) => b.textContent?.includes('•••607'))!
    const sem = blocos.find((b) => b.textContent?.includes('•••647'))!
    expect(com).toHaveTextContent('Titular Teste Um')
    expect(com).toHaveTextContent('identificado pela Capa')
    expect(com.textContent).not.toMatch(/titular não comprovado/)
    expect(sem).toHaveTextContent('titular não comprovado')
    expect(screen.getByTestId('performance-sem-titular')).toHaveTextContent('1 conta sem titular comprovado')
  })

  it('Com todas as contas identificadas o chip deixa de afirmar "sem titular comprovado"', async () => {
    mockar({ informado: { estado: 'disponivel', grupos: [grupo('2026-04', 'a', [fundo('FUNDO ALFA')], { contaMascarada: '•••607', titular: 'Titular Teste Um', titularOrigem: 'identificado-pela-capa' })], xpRetornoSemPeriodo: null } as never })
    await abrir()
    expect(screen.getByTestId('performance-sem-titular').textContent).not.toMatch(/sem titular comprovado/)
    expect(screen.getByTestId('performance-sem-titular')).toHaveTextContent('titulares identificados')
  })

  it('fonte "Ativos" marca as demais leituras como "Fora do recorte"', async () => {
    await abrir()
    await userEvent.click(screen.getByTestId('performance-filtro-fonte'))
    await userEvent.click(within(screen.getByTestId('performance-gaveta')).getByRole('button', { name: 'Ativos' }))
    expect(screen.getByTestId('performance-s3-fora')).toBeInTheDocument()
    expect(screen.getByTestId('performance-s4-fora')).toBeInTheDocument()
    expect(screen.getByTestId('performance-s2')).not.toHaveTextContent('Fora do recorte')
  })

  it('"Ver operações" leva a Patrimônio no mesmo período', async () => {
    const onNavigate = await abrir()
    await userEvent.click(screen.getByRole('button', { name: /Ver operações/ }))
    expect(onNavigate).toHaveBeenCalledWith('patrimonio', { periodo: ABR })
  })
})

describe('card Recebido — cada grupo com o seu rótulo', () => {
  it('Dividendos, FII e Rendimentos de ações aparecem cada um com o próprio nome', async () => {
    mockar()
    const comTres = (p: { ano: number; mes: number }) => ({ ...PROVENTOS(p, '99.99'), porGrupo: [{ grupo: 'Dividendos', total: '70.00', quantidade: 2, porNatureza: [] }, { grupo: 'RendimentosFii', total: '20.00', quantidade: 1, porNatureza: [] }, { grupo: 'RendimentosAcoes', total: '9.99', quantidade: 1, porNatureza: [] }] })
    ;(window as unknown as { aureon: { rendasRecebidas: { mensal: unknown } } }).aureon.rendasRecebidas.mensal = vi.fn(async (p: { ano: number; mes: number }) => comTres(p))
    render(<Performance onNavigate={vi.fn()} />)
    await waitFor(() => expect(document.querySelector('.performance__grupos')).not.toBeNull())
    expect([...document.querySelectorAll('.performance__grupos .r span:first-child')].map((e) => e.textContent)).toEqual(['Dividendos e JCP', 'Rendimentos de FII', 'Rendimentos de ações'])
  })
})
