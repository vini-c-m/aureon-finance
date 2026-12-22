import type { Kysely } from 'kysely'
import type { Database } from '../persistence/schema.js'
import { formatarDinheiro, paraDinheiro } from '../domain/dinheiro.js'
import { determinarPeriodo } from '../domain/periodo.js'
import { calcularProventosAnuais, calcularResultadoRealizadoAnual, derivarAnosCobertos, derivarAnosDisponiveis } from '../domain/rendas-anuais.js'
import { calcularAluguelAcoesAnual, derivarAnosDisponiveisAluguel, type ComponenteAluguelAcoes } from '../domain/aluguel-acoes.js'
import { grupoDaNatureza, identificarAtivo, type CoberturaDaConta, type GrupoRenda } from '../domain/rendas-recebidas.js'
import { derivarSerieFluxo, grupoParaTipoFluxo, TIPOS_FLUXO, type MesFluxoBase, type TipoFluxo } from '../domain/fluxo-renda.js'
import { IdentidadeContaBloqueadaError } from '../persistence/repositorio-identidade-conta.js'
import { listarAluguelAcoesVigentes } from '../persistence/repositorio-aluguel-acoes.js'
import { listarOperacoesSnapshotVigente } from '../persistence/repositorio-resultado-realizado.js'
import { listarProventosAReceber } from '../persistence/repositorio-proventos-a-receber.js'
import { resolverTitularesDeclarados } from '../persistence/repositorio-titularidade.js'
import { carregar } from './rendas-recebidas.js'
import { resultadoDto } from './rendas-anuais.js'
import type {
  FiltroTitularFluxoRendaIpc,
  FluxoRendaIpc,
  LancamentoFluxoRendaIpc,
  MesFluxoRendaIpc,
  ObterFluxoRendaInput,
  TipoFluxoRendaIpc,
  ValorFluxoRendaIpc
} from './ipc-contract.js'

/**
 * Fluxo de Renda. Read-model ADITIVO: compõe, sem criar fato nem persistir nada, as leituras que já existem
 * proventos efetivamente recebidos (Dividendos incl. JCP, Rendimentos de FIIs; `rendas-recebidas.ts`) e Aluguel Ações líquido
 * (`aluguel-acoes.ts`), ambos da Conta Corrente BTG pela data do crédito, com a cobertura/vigência de extrato já existentes. Nunca soma:
 * Resultado Realizado (leitura separada), "a receber" (Valores em Trânsito), D3 (RENDIMENTOS de ações, à vista ou de ações emprestadas) e D4.
 * Dividendos/JCP recebidos via aluguel NÃO são D3: entram em Dividendos (F14, decisão do usuário de 16/10/2026).
 *
 * Titular: só o vínculo declarado da conta (Capa ou decisão humana), nunca nome de arquivo; conta sem vínculo = "Não atribuído".
 * Ausência ≠ zero: mês sem extrato que o cubra é `sem-documentacao` (valores `null`).
 */

const NAO_ATRIBUIDO = 'Não atribuído'
const dinheiro = (centavos: number): string => formatarDinheiro({ centavos })
const par = (centavos: number): ValorFluxoRendaIpc => ({ valor: dinheiro(centavos), centavos })

const ROTULO_COMPONENTE: Record<ComponenteAluguelAcoes, string> = {
  TaxaRemuneracao: 'Aluguel — taxa de remuneração',
  ReembolsoCustodia: 'Aluguel — reembolso de custódia',
  Ir: 'Aluguel — IR (desconto)',
  Emolumentos: 'Aluguel — emolumentos (desconto)',
  Corretagem: 'Aluguel — corretagem (desconto)'
}
const ROTULO_NATUREZA: Record<string, string> = { Dividendo: 'Dividendo', JurosSobreCapital: 'JCP', RendimentoFii: 'Rendimento de FII', RendimentoAcao: 'Rendimento de ação' }

/** Fronteira de IPC: entrada malformada nunca chega à consulta. */
export function validarFiltroFluxoRenda(bruto: unknown): ObterFluxoRendaInput {
  const o = bruto as { ano?: unknown; titular?: unknown; tipos?: unknown } | null
  if (o === null || typeof o !== 'object') throw new Error('entrada inválida')
  const ano = o.ano
  if (ano !== null && ano !== undefined && (typeof ano !== 'number' || !Number.isInteger(ano) || ano < 1900 || ano > 2200)) throw new Error('ano inválido')
  const t = o.titular as { tipo?: unknown; nome?: unknown } | null | undefined
  let titular: FiltroTitularFluxoRendaIpc = { tipo: 'consolidado' }
  if (t && typeof t === 'object') {
    if (t.tipo === 'titular') {
      if (typeof t.nome !== 'string' || t.nome.trim() === '' || t.nome.length > 200) throw new Error('titular inválido')
      titular = { tipo: 'titular', nome: t.nome }
    } else if (t.tipo === 'nao-atribuido') titular = { tipo: 'nao-atribuido' }
    else if (t.tipo !== 'consolidado') throw new Error('titular inválido')
  }
  let tipos: TipoFluxoRendaIpc[] | null = null
  if (o.tipos !== null && o.tipos !== undefined) {
    if (!Array.isArray(o.tipos) || o.tipos.some((x) => !TIPOS_FLUXO.includes(x as TipoFluxo))) throw new Error('tipos inválidos')
    tipos = [...new Set(o.tipos as TipoFluxoRendaIpc[])]
  }
  return { ano: (ano as number | null | undefined) ?? null, titular, tipos }
}

export async function obterFluxoRenda(db: Kysely<Database>, entrada: ObterFluxoRendaInput): Promise<FluxoRendaIpc> {
  let carregado: Awaited<ReturnType<typeof carregar>>
  let aluguelLinhas: Awaited<ReturnType<typeof listarAluguelAcoesVigentes>>
  try {
    carregado = await carregar(db)
    aluguelLinhas = await listarAluguelAcoesVigentes(db)
  } catch (erro) {
    if (erro instanceof IdentidadeContaBloqueadaError) return { estado: 'identidade-bloqueada', motivo: erro.estado }
    throw erro
  }
  const { rendas, coberturas, conflitos, coberturaBtg } = carregado
  const cobBtg = coberturaBtg ? { coberturaBtg } : {}

  // Anos: pela evidência de TODOS os recortes (créditos, aluguel, extratos vigentes), nunca pelo filtro.
  const anosDisponiveis = [
    ...new Set([...derivarAnosDisponiveis(rendas.map((r) => r.dataCredito)), ...derivarAnosDisponiveisAluguel(aluguelLinhas), ...derivarAnosCobertos(coberturas)])
  ].sort((a, b) => a - b)
  if ((coberturas.length === 0 && conflitos.length === 0) || anosDisponiveis.length === 0) return { estado: 'sem-extrato', anosDisponiveis, ...cobBtg }
  const ano = entrada.ano ?? anosDisponiveis[anosDisponiveis.length - 1]!

  // Titular de cada conta: o vínculo declarado dos documentos da conta; vários titulares distintos = ambíguo = "Não atribuído".
  const escopos = await db.selectFrom('extrato_conta_escopo').select(['documento_fisico_id', 'conta_id']).execute()
  const contaDoDocumento = new Map(escopos.map((e) => [e.documento_fisico_id, e.conta_id]))
  const titularesDoc = await resolverTitularesDeclarados(db, escopos.map((e) => e.documento_fisico_id))
  const titularesPorConta = new Map<string, Set<string>>()
  for (const e of escopos) {
    const conj = titularesPorConta.get(e.conta_id) ?? new Set<string>()
    const t = titularesDoc.get(e.documento_fisico_id)
    if (t !== undefined) conj.add(t)
    titularesPorConta.set(e.conta_id, conj)
  }
  const titularDaConta = (contaId: string): string | null => {
    const c = titularesPorConta.get(contaId)
    return c && c.size === 1 ? [...c][0]! : null
  }
  const todasContas = [...titularesPorConta.keys()]
  const titulares = [...new Set(todasContas.map(titularDaConta).filter((t): t is string => t !== null))].sort((a, b) => a.localeCompare(b, 'pt-BR'))
  const temNaoAtribuido = todasContas.some((c) => titularDaConta(c) === null)

  const filtro = entrada.titular
  const contaPassa = (contaId: string | undefined): boolean => {
    if (filtro.tipo === 'consolidado') return true
    if (contaId === undefined) return false
    const t = titularDaConta(contaId)
    return filtro.tipo === 'titular' ? t === filtro.nome : t === null
  }
  const docPassa = (doc: string): boolean => contaPassa(contaDoDocumento.get(doc))
  const rendasF = rendas.filter((r) => docPassa(r.documentoFisicoId))
  const aluguelF = aluguelLinhas.filter((l) => docPassa(l.documentoFisicoId))
  const cobF = coberturas.filter((c: CoberturaDaConta) => contaPassa(c.contaId))
  const conflF = conflitos.filter((c: CoberturaDaConta) => contaPassa(c.contaId))

  const proventos = calcularProventosAnuais(ano, rendasF, cobF, conflF)
  const aluguel = calcularAluguelAcoesAnual(ano, aluguelF, cobF, conflF)

  // Base mensal por tipo. Com contas BTG suspensas (cobertura incompleta declarada) NENHUM mês é "completo" e zero nunca é afirmado.
  const base: MesFluxoBase[] = proventos.meses.map((m, i) => {
    const a = aluguel.meses[i]!
    const provDado = m.estado === 'com-renda' || (m.estado === 'zero-legitimo' && !coberturaBtg)
    const aluDado = a.estado === 'com-movimento' || (a.estado === 'zero-legitimo' && !coberturaBtg)
    if (!provDado && !aluDado) return { mes: m.mes, estado: 'sem-documentacao', valores: { Dividendos: null, RendimentosFii: null, RendimentosAcoes: null, AluguelAcoes: null } }
    const doGrupo = (g: GrupoRenda) => m.porGrupo.find((x) => x.grupo === g)?.totalCentavos ?? 0
    return {
      mes: m.mes,
      estado: m.cobertura.estado === 'completa' && !coberturaBtg ? 'completo' : 'parcial',
      valores: { Dividendos: doGrupo('Dividendos'), RendimentosFii: doGrupo('RendimentosFii'), RendimentosAcoes: doGrupo('RendimentosAcoes'), AluguelAcoes: a.liquidoCentavos ?? 0 }
    }
  })

  const selecionados = (entrada.tipos ?? [...TIPOS_FLUXO]).filter((t) => TIPOS_FLUXO.includes(t))
  const tiposEfetivos = selecionados.length > 0 ? selecionados : [...TIPOS_FLUXO]
  const serie = derivarSerieFluxo(base, tiposEfetivos)

  // Lançamentos que compõem cada mês (fato único: cada linha é um crédito/lançamento da Conta Corrente BTG; sem copiar nada).
  const rotuloTitular = (doc: string): string => {
    const c = contaDoDocumento.get(doc)
    return (c !== undefined ? titularDaConta(c) : null) ?? NAO_ATRIBUIDO
  }
  const lancPorMes = new Map<number, LancamentoFluxoRendaIpc[]>()
  const empilhar = (data: string, l: LancamentoFluxoRendaIpc) => {
    const p = determinarPeriodo(data)
    if (p === null || p.ano !== ano) return
    const lista = lancPorMes.get(p.mes) ?? []
    lista.push(l)
    lancPorMes.set(p.mes, lista)
  }
  for (const r of rendasF) {
    const ativo = identificarAtivo(r)
    empilhar(r.dataCredito, {
      data: r.dataCredito,
      tipo: grupoParaTipoFluxo(grupoDaNatureza(r.natureza)),
      natureza: ROTULO_NATUREZA[r.natureza] ?? r.natureza,
      ativo: ativo.tipo === 'ticker' ? ativo.ticker : ativo.identificacao,
      valor: par(r.valorCentavos),
      descricaoOriginal: r.descricaoOriginal,
      fonte: `Conta Corrente BTG › Movimentações, linha ${r.linha}`,
      titular: rotuloTitular(r.documentoFisicoId)
    })
  }
  for (const l of aluguelF) {
    const credito = l.componente === 'TaxaRemuneracao' || l.componente === 'ReembolsoCustodia'
    empilhar(l.data, {
      data: l.data,
      tipo: 'AluguelAcoes',
      natureza: ROTULO_COMPONENTE[l.componente],
      ativo: l.ticker,
      valor: par(credito ? l.valorCentavos : -l.valorCentavos),
      descricaoOriginal: l.descricaoOriginal,
      fonte: `Conta Corrente BTG › Movimentações, linha ${l.linha}`,
      titular: rotuloTitular(l.documentoFisicoId)
    })
  }

  const meses: MesFluxoRendaIpc[] = serie.meses.map((m) => ({
    mes: m.mes,
    estado: m.estado,
    valores: {
      Dividendos: m.valores.Dividendos === null ? null : par(m.valores.Dividendos),
      RendimentosFii: m.valores.RendimentosFii === null ? null : par(m.valores.RendimentosFii),
      RendimentosAcoes: m.valores.RendimentosAcoes === null ? null : par(m.valores.RendimentosAcoes),
      AluguelAcoes: m.valores.AluguelAcoes === null ? null : par(m.valores.AluguelAcoes)
    },
    total: m.totalCentavos === null ? null : par(m.totalCentavos),
    acumulado: m.acumuladoCentavos === null ? null : { valor: dinheiro(m.acumuladoCentavos), meses: m.acumuladoMeses, incluiMesParcial: m.acumuladoIncluiParcial },
    variacao: m.variacao === null ? null : { delta: par(m.variacao.deltaCentavos), percentual: m.variacao.percentual, envolveMesParcial: m.variacao.envolveMesParcial },
    lancamentos: (lancPorMes.get(m.mes) ?? []).sort((x, y) => x.data.localeCompare(y.data) || x.fonte.localeCompare(y.fonte))
  }))

  // Leituras SEPARADAS (nunca somadas ao fluxo): resultado realizado (só consolidado) e "a receber".
  let resultadoRealizado: Extract<FluxoRendaIpc, { estado: 'disponivel' }>['resultadoRealizado'] = { vigente: false }
  if (filtro.tipo === 'consolidado') {
    const consulta = await listarOperacoesSnapshotVigente(db)
    if (consulta.vigente) {
      const operacoes = consulta.operacoes.map((op) => ({ id: op.id, ativo: op.ativo, operacao: op.operacao, data: op.data, tipo: op.tipo, corretora: op.corretora, resultadoCentavos: op.resultadoCentavos, percentualResultado: op.percentualResultado }))
      resultadoRealizado = resultadoDto(calcularResultadoRealizadoAnual(ano, operacoes))
    }
  }
  const aReceberLinhas = (await listarProventosAReceber(db)).filter((l) => (filtro.tipo === 'consolidado' ? true : filtro.tipo === 'titular' ? l.titular === filtro.nome : l.titular === null))
  const aReceber = aReceberLinhas.length === 0 ? null : { quantidade: aReceberLinhas.length, total: dinheiro(aReceberLinhas.reduce((s, l) => s + paraDinheiro(l.valor).centavos, 0)) }

  return {
    estado: 'disponivel',
    ...cobBtg,
    ano,
    anosDisponiveis,
    titulares,
    temNaoAtribuido,
    filtroTitular: filtro,
    tiposSelecionados: tiposEfetivos,
    meses,
    acumulado: {
      total: dinheiro(serie.acumulado.totalCentavos),
      mesesComDado: serie.acumulado.mesesComDado,
      mesesParciais: serie.acumulado.mesesParciais,
      mesesSemDocumentacao: serie.acumulado.mesesSemDocumentacao,
      totalDoAno: serie.acumulado.totalDoAno
    },
    composicao: serie.composicao.map((c) => ({ tipo: c.tipo, total: dinheiro(c.totalCentavos), participacao: c.participacao })),
    processamentoDesatualizado: proventos.processamentoDesatualizado || aluguel.processamentoDesatualizado,
    resultadoRealizado,
    resultadoRealizadoPorTitular: filtro.tipo !== 'consolidado',
    aReceber
  }
}
