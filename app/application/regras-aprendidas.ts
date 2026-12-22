import type { Kysely } from 'kysely'
import { corrigirAlvoRegraAprendidaTransacao } from './corrigir-regra-aprendida.js'
import type { Database } from '../persistence/schema.js'
import { obterDadosAprendizadoTransacao, obterChaveObservadaPosicao } from '../persistence/repositorio-consulta.js'
import { listarRegras, obterRegraPorId, registrarDecisaoNaTransacao, type RegraPersistida } from '../persistence/repositorio-regra-aprendida-transacao.js'
import {
  desativarRegraAprendida,
  listarRegrasAprendidasPatrimoniais,
  obterRegraAprendidaPatrimonialPorId,
  registrarRegraAprendida,
  RegraAprendidaInvalidaError,
  type RegraAprendidaPatrimonialListada
} from '../persistence/repositorio-regra-aprendida-patrimonial.js'
import { atualizarRegraTerceiros, listarRegrasTerceiros, obterRegraTerceirosPorId, type RegraTerceiros } from '../persistence/repositorio-regra-terceiros.js'
import type { RegraAprendidaAcaoResult, RegraAprendidaListaIpc } from './ipc-contract.js'

/**
 * Governança do conhecimento aprendido (S6): lista read-only + "Esquecer"/"Reativar" explícitos, sobre a infraestrutura S1–S5 e a
 * patrimonial existente — nenhuma regra de matching, identidade ou transição é decidida aqui.
 *
 * Privacidade: a lista mostra só a descrição principal do lançamento (a mesma já exibida em Movimentações), nunca o complemento/
 * contraparte (que não sai do processo principal por IPC), nunca valor, id, versão, JSON nem chave normalizada. O `ref` é um
 * identificador OPACO só para o renderer devolver nas ações; a UI não o exibe.
 */

const ROTULO_ORIGEM: Readonly<Record<string, string>> = {
  'lancamento-banco-a': 'Extrato de conta corrente',
  'lancamento-santander': 'Santander · extrato',
  'lancamento-manual': 'Lançamento manual',
  'lancamento-c6': 'C6 · extrato',
  'lancamento-fatura-c6': 'C6 · fatura',
  'lancamento-fatura-itau': 'Itaú · fatura',
  'lancamento-fatura-santander': 'Santander · fatura',
  'posicao-btg': 'BTG · ações',
  'posicao-btg-renda-fixa': 'BTG · renda fixa',
  'posicao-btg-fundos': 'BTG · fundos',
  'posicao-xp': 'XP',
  'posicao-ativos': 'Planilha Ativos'
}
const rotuloOrigem = (origemTipo: string) => ROTULO_ORIGEM[origemTipo] ?? 'Documento importado'

const MOTIVO_SUSPENSAO: Readonly<Record<string, string>> = {
  divergencia: 'Suspensa: decisões diferentes para o mesmo tipo de lançamento.',
  'segunda-correcao': 'Suspensa: suas correções alternaram entre classificações.'
}

function refTransacao(id: number) {
  return `transacao:${id}`
}
function refPatrimonio(id: number) {
  return `patrimonio:${id}`
}
function lerRef(ref: unknown): { tipo: 'transacao' | 'patrimonio' | 'terceiros'; id: number } | null {
  if (typeof ref !== 'string') return null
  const m = /^(transacao|patrimonio|terceiros):(\d+)$/.exec(ref)
  return m ? { tipo: m[1] as 'transacao' | 'patrimonio' | 'terceiros', id: Number(m[2]) } : null
}
export function validarRefRegraAprendida(raw: unknown): string {
  if (lerRef(raw) === null) throw new Error('ref inválida')
  return raw as string
}

/** Última evidência (decisão humana) que sustenta a regra — para o texto reconhecível e para reativar. */
function evidenciaDe(regra: RegraPersistida) {
  const evidencias = regra.estado.evidencias
  return evidencias.length > 0 ? evidencias[evidencias.length - 1]! : null
}

async function identificacaoTransacao(db: Kysely<Database>, regra: RegraPersistida): Promise<string> {
  const evidencia = evidenciaDe(regra)
  const dados = evidencia === null ? null : await obterDadosAprendizadoTransacao(db, Number(evidencia.eventoId))
  if (dados === null) return 'Lançamento reconhecido pelo texto'
  // N3: a parte numérica varia entre ocorrências — nunca mostrar um identificador específico como se fosse a regra.
  const base = regra.estado.padrao.modo === 'modelo' ? dados.descricao.replace(/\d{4,}/g, '…') : dados.descricao
  return dados.complemento !== null ? `${base} · contraparte identificada` : base
}

async function itemTransacao(db: Kysely<Database>, regra: RegraPersistida): Promise<RegraAprendidaListaIpc> {
  const { estado } = regra
  const evidencia = evidenciaDe(regra)
  return {
    ref: refTransacao(regra.id),
    dominio: estado.padrao.sentido === 'saida' ? 'Despesa' : 'Receita',
    identificacao: await identificacaoTransacao(db, regra),
    categoria: estado.alvo.categoria,
    subcategoria: estado.alvo.subcategoria,
    estado: estado.status,
    origem: rotuloOrigem(estado.padrao.origemTipo),
    aguardandoConfirmacao: estado.status === 'candidata',
    observacao: estado.status === 'suspensa' ? (MOTIVO_SUSPENSAO[estado.motivoSuspensao ?? ''] ?? 'Suspensa por segurança.') : estado.status === 'desativada' ? 'Esquecida por você.' : estado.status === 'candidata' ? 'Aguardando confirmação: uma segunda decisão sua compatível ativa a regra.' : null,
    podeEsquecer: estado.status === 'ativa',
    podeReativar: (estado.status === 'suspensa' || estado.status === 'desativada') && evidencia !== null
  }
}

async function itemPatrimonio(db: Kysely<Database>, regra: RegraAprendidaPatrimonialListada): Promise<RegraAprendidaListaIpc> {
  const exemplo = regra.posicaoExemploId === null ? null : await obterChaveObservadaPosicao(db, regra.posicaoExemploId)
  const fallback = regra.identidade.tipo === 'forte' ? regra.identidade.codigoNormalizado : regra.identidade.nomeNormalizado
  return {
    ref: refPatrimonio(regra.id),
    dominio: 'Patrimônio',
    identificacao: exemplo?.chave ?? fallback,
    categoria: regra.categoria,
    subcategoria: regra.subcategoria,
    estado: regra.estado,
    origem: regra.identidade.tipo === 'forte' ? 'Qualquer instituição (código do ativo)' : rotuloOrigem(regra.identidade.origemTipo),
    aguardandoConfirmacao: false,
    observacao: regra.estado === 'desativada' ? 'Esquecida por você.' : null,
    podeEsquecer: regra.estado === 'ativa',
    podeReativar: regra.estado === 'desativada'
  }
}

function itemTerceiros(regra: RegraTerceiros): RegraAprendidaListaIpc {
  const suspensa = regra.status === 'suspensa'
  return {
    ref: `terceiros:${regra.id}`,
    dominio: 'Compras de terceiros',
    terceiro: regra.terceiro,
    identificacao: regra.parcelada ? `${regra.descricao} · compra parcelada` : regra.descricao,
    categoria: regra.categoria ?? '',
    subcategoria: regra.subcategoria ?? '',
    estado: regra.status,
    origem: rotuloOrigem(regra.origemTipo),
    aguardandoConfirmacao: regra.status === 'candidata',
    observacao: suspensa ? 'Suspensa: você corrigiu uma compra que esta regra tinha marcado como de terceiro.' : regra.status === 'desativada' ? 'Esquecida por você (ou a fatura de origem foi excluída).' : regra.status === 'candidata' ? 'Aguardando confirmação: ainda não se aplica sozinha (falta uma segunda decisão sua igual, ou há decisão sua em sentido contrário).' : null,
    podeEsquecer: regra.status === 'ativa',
    podeReativar: regra.status === 'suspensa' || regra.status === 'desativada'
  }
}

export async function listarRegrasAprendidasIpc(db: Kysely<Database>): Promise<RegraAprendidaListaIpc[]> {
  const [transacoes, patrimoniais, terceiros] = await Promise.all([listarRegras(db), listarRegrasAprendidasPatrimoniais(db), listarRegrasTerceiros(db)])
  const itens: RegraAprendidaListaIpc[] = []
  for (const r of transacoes) itens.push(await itemTransacao(db, r))
  for (const r of patrimoniais) itens.push(await itemPatrimonio(db, r))
  for (const r of terceiros) itens.push(itemTerceiros(r))
  return itens
}

/** Corrige a categoria (alvo) de uma regra aprendida de TRANSAÇÃO — só o futuro; patrimônio fica fora. */
export async function alterarAlvoRegraAprendidaIpc(db: Kysely<Database>, ref: string, categoria: unknown, subcategoria: unknown): Promise<RegraAprendidaAcaoResult> {
  const alvo = lerRef(ref)
  if (alvo === null || alvo.tipo !== 'transacao' || typeof categoria !== 'string' || typeof subcategoria !== 'string') return { sucesso: false, mensagem: 'Esta regra não está mais disponível. Atualize a lista.' }
  const r = await corrigirAlvoRegraAprendidaTransacao(db, alvo.id, categoria, subcategoria)
  return r.sucesso ? { sucesso: true } : { sucesso: false, mensagem: r.mensagem }
}

const INDISPONIVEL: RegraAprendidaAcaoResult = { sucesso: false, mensagem: 'Esta regra não está mais disponível. Atualize a lista.' }
const CONFLITO: RegraAprendidaAcaoResult = { sucesso: false, mensagem: 'A regra foi alterada em outro lugar. Atualize a lista e tente novamente.' }

/** "Esquecer": desativação existente (S1/S2 para transação; `desativarRegraAprendida` para patrimônio). Nunca DELETE; nada retroativo. */
export async function esquecerRegraAprendidaDaListaIpc(db: Kysely<Database>, ref: string): Promise<RegraAprendidaAcaoResult> {
  const alvo = lerRef(ref)
  if (alvo === null) return INDISPONIVEL
  if (alvo.tipo === 'terceiros') {
    return db.transaction().execute(async (trx) => {
      const regra = await obterRegraTerceirosPorId(trx, alvo.id)
      if (regra === null || regra.status !== 'ativa') return INDISPONIVEL
      await atualizarRegraTerceiros(trx, regra.id, { status: 'desativada' }, { efeito: 'esquecida', origemEntidadeId: null })
      return { sucesso: true } as const
    })
  }
  if (alvo.tipo === 'transacao') {
    return db.transaction().execute(async (trx) => {
      const regra = await obterRegraPorId(trx, alvo.id)
      if (regra === null || regra.estado.status !== 'ativa') return INDISPONIVEL
      const r = await registrarDecisaoNaTransacao(trx, { padrao: regra.estado.padrao, decisao: { tipo: 'desativacao' }, versaoEsperada: regra.versao })
      return r.sucesso ? ({ sucesso: true } as const) : CONFLITO
    })
  }
  const regra = await obterRegraAprendidaPatrimonialPorId(db, alvo.id)
  if (regra === null || regra.estado !== 'ativa') return INDISPONIVEL
  const r = await desativarRegraAprendida(db, regra.identidade, regra.versao)
  return r.sucesso ? { sucesso: true } : r.motivo === 'conflito_versao' ? CONFLITO : INDISPONIVEL
}

/**
 * "Reativar": ato humano explícito para regra suspensa/desativada (nunca automático). Transação: decisão `reativacao` da S1 (alvo = último
 * alvo conhecido, contador reinicia, evidências preservadas). Patrimônio: a mesma escrita de "registrar regra" com a categoria já
 * guardada (revalidada contra a taxonomia). Nada reclassifica o passado — só ocorrências futuras voltam a usar a regra.
 */
export async function reativarRegraAprendidaDaListaIpc(db: Kysely<Database>, ref: string): Promise<RegraAprendidaAcaoResult> {
  const alvo = lerRef(ref)
  if (alvo === null) return INDISPONIVEL
  if (alvo.tipo === 'terceiros') {
    return db.transaction().execute(async (trx) => {
      const regra = await obterRegraTerceirosPorId(trx, alvo.id)
      if (regra === null || (regra.status !== 'suspensa' && regra.status !== 'desativada')) return INDISPONIVEL
      await atualizarRegraTerceiros(trx, regra.id, { status: 'ativa' }, { efeito: 'reativada', origemEntidadeId: null })
      return { sucesso: true } as const
    })
  }
  if (alvo.tipo === 'transacao') {
    return db.transaction().execute(async (trx) => {
      const regra = await obterRegraPorId(trx, alvo.id)
      if (regra === null || (regra.estado.status !== 'suspensa' && regra.estado.status !== 'desativada')) return INDISPONIVEL
      const evidencia = evidenciaDe(regra)
      if (evidencia === null) return INDISPONIVEL
      const r = await registrarDecisaoNaTransacao(trx, {
        padrao: regra.estado.padrao,
        decisao: { tipo: 'reativacao', eventoId: evidencia.eventoId, alvo: regra.estado.alvo, variaveis: evidencia.variaveis },
        versaoEsperada: regra.versao,
        origemEntidadeDefinitivaId: Number(evidencia.eventoId)
      })
      return r.sucesso ? ({ sucesso: true } as const) : CONFLITO
    })
  }
  const regra = await obterRegraAprendidaPatrimonialPorId(db, alvo.id)
  if (regra === null || regra.estado !== 'desativada') return INDISPONIVEL
  try {
    const r = await registrarRegraAprendida(db, regra.identidade, regra.versao, regra.categoria, regra.subcategoria)
    return r.sucesso ? { sucesso: true } : r.motivo === 'conflito_versao' ? CONFLITO : INDISPONIVEL
  } catch (error) {
    if (error instanceof RegraAprendidaInvalidaError) return { sucesso: false, mensagem: 'A categoria desta regra não existe mais na taxonomia patrimonial.' }
    throw error
  }
}
