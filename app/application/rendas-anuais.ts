import type { Kysely } from 'kysely'
import type { Database } from '../persistence/schema.js'
import { formatarDinheiro } from '../domain/dinheiro.js'
import {
  calcularProventosAnuais,
  calcularResultadoRealizadoAnual,
  derivarAnosCobertos,
  derivarAnosDisponiveis,
  type ProventosAnuais,
  type ResultadoRealizadoAnual
} from '../domain/rendas-anuais.js'
import type { GrupoRenda, TotalPorNatureza } from '../domain/rendas-recebidas.js'
import { IdentidadeContaBloqueadaError } from '../persistence/repositorio-identidade-conta.js'
import { listarOperacoesSnapshotVigente } from '../persistence/repositorio-resultado-realizado.js'
import { carregar } from './rendas-recebidas.js'
import { obterAluguelAcoesAnual, type AluguelAcoesAnual, type MotivoIndisponivelAluguelAcoes } from './aluguel-acoes.js'
import type {
  ProventosAnuaisIpc,
  RendasAnuaisIpc,
  ResultadoRealizadoAnualIpc,
  TipoRendaAnualIpc,
  TotalPorNaturezaRendasIpc
} from './ipc-contract.js'

/**
 * Rendimentos por tipo e por ano. Compõe, sem criar fato, a leitura de proventos
 * efetivamente recebidos (data do crédito) e a de Resultado Realizado (operações encerradas), sempre SEPARADAS: não existe total
 * combinado (pendência P4). Os sete tipos pedidos pelo usuário aparecem todos, cada um com seu estado real e o MOTIVO quando não há valor
 * o texto das limitações vem pronto daqui (o renderer não interpreta regra financeira).
 */
const dinheiro = (centavos: number) => formatarDinheiro({ centavos })

const MOTIVO_COBERTURA_INSUFICIENTE = (contas: number): string =>
  `Há extrato(s) da Conta Corrente BTG neste ano, mas nenhum mês está coberto para todas as ${contas} contas conhecidas; por isso o Aureon não afirma nada sobre o ano. Isso não significa que não houve proventos: importe os extratos das contas que faltam.`
const CONFLITO_MOTIVO =
  'Recebemos versões do extrato BTG deste ano que não batem (em conflito de versão): os proventos delas não são somados até você escolher qual usar, em Pendências.'
/** Pacote 4 ETAPA 3: a corretagem do aluguel nunca traz o ativo — o líquido AGREGADO do ano é seguro e lido; a visão POR ativo continua bloqueada. */
const MOTIVO_ALUGUEL_SEM_METODO_POR_ATIVO =
  'Líquido do ano (taxa de remuneração, IR, emolumentos, corretagem e reembolso de custódia). A corretagem nunca traz o ativo na fonte, então o Aureon não mostra este valor POR ativo: dividir a corretagem entre os ativos seria uma estimativa, e o Aureon não estima — só o total do ano é afirmado.'
const MOTIVO_ALUGUEL_INDISPONIVEL: Record<MotivoIndisponivelAluguelAcoes, string> = {
  'sem-extrato-vigente': 'Nenhum extrato em uso da Conta Corrente BTG cobre este período; sem ele não há como saber o que foi movimentado em Aluguel Ações.',
  'cobertura-insuficiente': 'Há extrato(s) da Conta Corrente BTG neste ano, mas nenhum mês está coberto para todas as contas conhecidas; por isso o Aureon não afirma nada sobre o ano.',
  'conflito-de-vigencia': CONFLITO_MOTIVO
}
const MOTIVO_MAPEAMENTO =
  'Esta renda é o lucro ou prejuízo de operações encerradas, mas ainda falta definir com você quais tipos de operação do documento pertencem a ela. Enquanto isso, o resultado aparece abaixo separado pelo tipo que o próprio documento informa, sem ser atribuído a esta renda.'
const MOTIVO_SEM_FONTE_INTERNACIONAIS =
  'Não há fonte de renda para ações internacionais no que o Aureon lê hoje (BDR é recibo listado no Brasil e fica em Dividendos quando creditado). Nenhum valor é exibido.'
const MOTIVO_SEM_FONTE_CRIPTO = 'Não há nenhum documento de cripto lido pelo Aureon (só existe a categoria na taxonomia). Nenhum valor é exibido.'

function naturezas(lista: readonly TotalPorNatureza[]): TotalPorNaturezaRendasIpc[] {
  return lista.map((n) => ({ natureza: n.natureza, total: dinheiro(n.totalCentavos), quantidade: n.quantidade }))
}

function proventosDto(p: ProventosAnuais): Extract<ProventosAnuaisIpc, { estado: 'disponivel' }> {
  return {
    estado: 'disponivel',
    total: dinheiro(p.totalCentavos),
    quantidade: p.quantidade,
    anoCompleto: p.anoCompleto,
    mesesComCoberturaCompleta: p.mesesComCoberturaCompleta,
    processamentoDesatualizado: p.processamentoDesatualizado,
    meses: p.meses.map((m) => ({
      mes: m.mes,
      estado: m.estado,
      total: m.totalCentavos === null ? null : dinheiro(m.totalCentavos),
      quantidade: m.quantidade,
      porGrupo: m.porGrupo.map((g) => ({ grupo: g.grupo, total: dinheiro(g.totalCentavos) })),
      cobertura: m.cobertura
    })),
    porGrupo: p.porGrupo.map((g) => ({ grupo: g.grupo, total: dinheiro(g.totalCentavos), quantidade: g.quantidade, porNatureza: naturezas(g.porNatureza) })),
    porAtivo: p.porAtivo.map((a) => ({ ativo: a.ativo, total: dinheiro(a.totalCentavos), quantidade: a.quantidade, porNatureza: naturezas(a.porNatureza) }))
  }
}

export function resultadoDto(r: ResultadoRealizadoAnual): Extract<ResultadoRealizadoAnualIpc, { vigente: true }> {
  return {
    vigente: true,
    resultadoLiquido: dinheiro(r.resultadoLiquidoCentavos),
    ganhosRealizados: dinheiro(r.ganhosRealizadosCentavos),
    perdasRealizadas: dinheiro(r.perdasRealizadasCentavos),
    quantidadeOperacoes: r.quantidadeOperacoes,
    meses: r.meses.map((m) => ({ mes: m.mes, resultadoLiquido: m.resultadoLiquidoCentavos === null ? null : dinheiro(m.resultadoLiquidoCentavos), quantidade: m.quantidade })),
    porTipo: r.porTipo.map((t) => ({ tipo: t.tipo, quantidadeOperacoes: t.quantidadeOperacoes, resultadoLiquido: dinheiro(t.resultadoLiquidoCentavos) }))
  }
}

function aluguelAcoesLinha(aluguel: AluguelAcoesAnual | null): Pick<TipoRendaAnualIpc, 'estado' | 'total' | 'motivo'> {
  if (aluguel === null) return { estado: 'indisponivel', total: null, motivo: MOTIVO_ALUGUEL_INDISPONIVEL['sem-extrato-vigente'] }
  if (aluguel.estado === 'identidade-bloqueada') {
    return { estado: 'indisponivel', total: null, motivo: 'A identidade da conta do extrato está bloqueada; o Aluguel Ações não é lido até resolver essa pendência.' }
  }
  if (aluguel.estado === 'indisponivel') return { estado: 'indisponivel', total: null, motivo: MOTIVO_ALUGUEL_INDISPONIVEL[aluguel.motivo] }
  const base = MOTIVO_ALUGUEL_SEM_METODO_POR_ATIVO
  if (!aluguel.anoCompleto || aluguel.coberturaBtg) {
    return { estado: 'parcial', total: aluguel.liquido, motivo: `${base} Cobertura: ${aluguel.mesesComCoberturaCompleta} de 12 meses do ano.` }
  }
  return { estado: 'disponivel', total: aluguel.liquido, motivo: base }
}

function tiposDto(proventos: ProventosAnuaisIpc, ano: number | null, aluguel: AluguelAcoesAnual | null): TipoRendaAnualIpc[] {
  const doGrupo = (grupo: GrupoRenda): Pick<TipoRendaAnualIpc, 'estado' | 'total' | 'motivo'> => {
    if (proventos.estado === 'identidade-bloqueada') {
      return { estado: 'indisponivel', total: null, motivo: 'A identidade da conta do extrato está bloqueada; os proventos não são lidos até resolver essa pendência.' }
    }
    if (proventos.estado === 'ausente' && proventos.coberturaBtg) {
      return { estado: 'indisponivel', total: null, motivo: 'Há contas BTG temporariamente suspensas. As contas disponíveis não permitem afirmar um valor deste tipo no ano; isso não significa zero.' }
    }
    if (proventos.estado === 'ausente' && proventos.conflitoVigencia) {
      return { estado: 'indisponivel', total: null, motivo: CONFLITO_MOTIVO }
    }
    if (proventos.estado === 'ausente' && proventos.coberturaInsuficiente) {
      return { estado: 'indisponivel', total: null, motivo: MOTIVO_COBERTURA_INSUFICIENTE(proventos.coberturaInsuficiente.contasConhecidas) }
    }
    if (proventos.estado === 'ausente' || ano === null) {
      return { estado: 'indisponivel', total: null, motivo: 'Nenhum extrato em uso da Conta Corrente BTG cobre este período; sem ele não há como saber o que foi recebido.' }
    }
    const total = proventos.porGrupo.find((g) => g.grupo === grupo)?.total ?? null
    if (!proventos.anoCompleto || proventos.coberturaBtg) {
      const conflito = proventos.meses.some((m) => m.cobertura.conflitoVigencia === true)
      return {
        estado: 'parcial',
        total: total ?? (!proventos.coberturaBtg && proventos.meses.some((m) => m.cobertura.estado === 'completa') ? '0.00' : null),
        motivo: `Soma dos créditos identificados: os extratos cobrem o mês inteiro em ${proventos.mesesComCoberturaCompleta} de 12 meses de ${ano}. Não é o total do ano.${conflito ? ` ${CONFLITO_MOTIVO}` : ''}`
      }
    }
    return { estado: 'disponivel', total: total ?? '0.00', motivo: null }
  }
  return [
    { tipo: 'RendimentosFii', rotulo: 'Rendimentos FIIs', origem: 'Proventos recebidos (Conta Corrente BTG)', ...doGrupo('RendimentosFii') },
    { tipo: 'Dividendos', rotulo: 'Dividendos (inclui JCP)', origem: 'Proventos recebidos (Conta Corrente BTG)', ...doGrupo('Dividendos') },
    // Rubrica própria, separada de Dividendos. Só aparece quando há crédito no ano (nenhum ano ganha uma linha "zero" que antes não tinha).
    ...(proventos.estado === 'disponivel' && proventos.porGrupo.some((g) => g.grupo === 'RendimentosAcoes')
      ? [{ tipo: 'RendimentosAcoes' as const, rotulo: 'Rendimentos de ações', origem: 'Proventos recebidos (Conta Corrente BTG)', ...doGrupo('RendimentosAcoes') }]
      : []),
    { tipo: 'AluguelAcoes', rotulo: 'Aluguel Ações', origem: 'Remuneração do empréstimo (Conta Corrente BTG)', ...aluguelAcoesLinha(aluguel) },
    { tipo: 'RendaOpcoes', rotulo: 'Renda com Opções', origem: 'Resultado de operações encerradas', estado: 'mapeamento-pendente', total: null, motivo: MOTIVO_MAPEAMENTO },
    { tipo: 'RendaAcoesBrasil', rotulo: 'Renda com Ações Brasil', origem: 'Resultado de operações encerradas', estado: 'mapeamento-pendente', total: null, motivo: MOTIVO_MAPEAMENTO },
    { tipo: 'RendaAcoesInternacionais', rotulo: 'Renda com Ações Internacionais', origem: null, estado: 'sem-fonte', total: null, motivo: MOTIVO_SEM_FONTE_INTERNACIONAIS },
    { tipo: 'RendaCripto', rotulo: 'Renda com Cripto', origem: null, estado: 'sem-fonte', total: null, motivo: MOTIVO_SEM_FONTE_CRIPTO }
  ]
}

/** Fronteira de IPC: ano malformado nunca chega à consulta. `null` = o ano mais recente com evidência. */
export function validarAnoRendas(bruto: unknown): number | null {
  if (bruto === null || bruto === undefined) return null
  if (typeof bruto !== 'number' || !Number.isInteger(bruto) || bruto < 1900 || bruto > 2200) throw new Error('ano inválido')
  return bruto
}

export async function obterRendasAnuais(db: Kysely<Database>, anoPedido: number | null): Promise<RendasAnuaisIpc> {
  // Proventos: cada falha é um ESTADO (identidade bloqueada), nunca lista vazia ou zero.
  let carregado: Awaited<ReturnType<typeof carregar>> | { bloqueio: string } | null = null
  try {
    carregado = await carregar(db)
  } catch (erro) {
    if (erro instanceof IdentidadeContaBloqueadaError) carregado = { bloqueio: erro.estado }
    else throw erro
  }
  const consulta = await listarOperacoesSnapshotVigente(db)
  const operacoes = consulta.vigente
    ? consulta.operacoes.map((op) => ({
        id: op.id,
        ativo: op.ativo,
        operacao: op.operacao,
        data: op.data,
        tipo: op.tipo,
        corretora: op.corretora,
        resultadoCentavos: op.resultadoCentavos,
        percentualResultado: op.percentualResultado
      }))
    : []

  const rendas = carregado && 'rendas' in carregado ? carregado.rendas : []
  const coberturas = carregado && 'coberturas' in carregado ? carregado.coberturas : []
  // Anos de créditos, de operações E anos cobertos por extrato vigente (mesmo sem nenhum crédito: zero legítimo × sem cobertura).
  const anosDisponiveis = [
    ...new Set([...derivarAnosDisponiveis(rendas.map((r) => r.dataCredito)), ...derivarAnosDisponiveis(operacoes.map((o) => o.data)), ...derivarAnosCobertos(coberturas)])
  ].sort((a, b) => a - b)
  const coberturaBtg = carregado && 'rendas' in carregado ? carregado.coberturaBtg : undefined
  const ano = anoPedido ?? anosDisponiveis[anosDisponiveis.length - 1] ?? null

  let proventos: ProventosAnuaisIpc
  if (carregado && 'bloqueio' in carregado) proventos = { estado: 'identidade-bloqueada', motivo: carregado.bloqueio as never }
  else if (!carregado || (carregado.coberturas.length === 0 && carregado.conflitos.length === 0) || ano === null) proventos = { estado: 'ausente' }
  else {
    const calculado = calcularProventosAnuais(ano, carregado.rendas, carregado.coberturas, carregado.conflitos)
    const comConflito = calculado.meses.some((m) => m.cobertura.conflitoVigencia === true)
    // Nenhum crédito e nenhum mês coberto: não há base para afirmar nada sobre o ano (ausência ≠ zero).
    proventos =
      calculado.quantidade === 0 && calculado.mesesComCoberturaCompleta === 0
        ? {
            estado: 'ausente',
            ...(comConflito ? { conflitoVigencia: true as const } : {}),
            ...(!comConflito && calculado.meses.some((m) => m.cobertura.estado !== 'nenhuma')
              ? {
                  coberturaInsuficiente: {
                    contasConhecidas: Math.max(...calculado.meses.map((m) => m.cobertura.contasConhecidas)),
                    mesesComAlgumaCobertura: calculado.meses.filter((m) => m.cobertura.estado !== 'nenhuma').length
                  }
                }
              : {})
          }
        : proventosDto(calculado)
  }

  if (coberturaBtg) {
    proventos = { ...proventos, coberturaBtg }
    if (proventos.estado === 'disponivel') {
      if (proventos.quantidade === 0) proventos = { estado: 'ausente', coberturaBtg }
      else {
        proventos.anoCompleto = false
        proventos.meses = proventos.meses.map(m => ({ ...m,
          ...(m.estado === 'zero-legitimo' ? { estado: 'sem-cobertura' as const, total: null } : {}),
          porGrupo: (['Dividendos', 'RendimentosFii', 'RendimentosAcoes'] as const).map(grupo => ({ grupo, total: m.porGrupo.find(g => g.grupo === grupo)?.total ?? null }))
        }))
      }
    }
  }

  const resultadoRealizado: ResultadoRealizadoAnualIpc = !consulta.vigente || ano === null ? { vigente: false } : resultadoDto(calcularResultadoRealizadoAnual(ano, operacoes))

  // Aluguel Ações (Pacote 4 ETAPA 3): leitura independente (mesma identidade/cobertura de `proventos`,
  // mas com seu próprio tratamento de identidade bloqueada — nunca herda silenciosamente o estado de `carregado`).
  const aluguel: AluguelAcoesAnual | null = ano !== null ? await obterAluguelAcoesAnual(db, ano) : null

  return { ...(coberturaBtg ? { coberturaBtg } : {}), ano, anosDisponiveis, tipos: tiposDto(proventos, ano, aluguel), proventos, resultadoRealizado }
}
