import { createHash } from 'node:crypto'
import BetterSqlite3 from 'better-sqlite3'
import type { Kysely } from 'kysely'
import type { Database } from '../persistence/schema.js'
import { identificarDocumentoFisico } from '../domain/documento-fisico.js'
import { fonteBytesPorHash, executarBackfillEscopoSantander, previaBackfillEscopoSantander, type PreviaBackfillSantander } from './backfill-escopo-santander.js'
import { criarBackupVerificadoDoBanco, type BackupBanco } from '../persistence/backup-banco.js'
import { ingestaoPermitida } from '../persistence/repositorio-identidade-conta.js'
import { avaliarProntidaoFiltroSantander, type ProntidaoFiltroSantander } from '../persistence/repositorio-escopo-extrato-santander.js'
import { obterFinanceiroMensal, listarMesesFinanceiroDisponiveis } from './financeiro-mensal.js'
import { obterResumoHome } from './home.js'
import type {
  ExecutarManutencaoSantanderInput,
  PreviaManutencaoSantanderInput,
  PreviaManutencaoSantanderIpc,
  ResultadoManutencaoSantanderIpc
} from './ipc-contract.js'

/**
 * Manutenção PONTUAL do backfill de escopo dos extratos Santander já importados.
 * O usuário reapresenta o PDF; a identidade documental é o HASH dos bytes (nunca o nome). Usa a chave ESTÁVEL da
 * instalação (cofre do SO): sem chave, nada é feito — nunca uma chave efêmera. Só escreve o escopo/vigência (e a
 * referência de identidade) — não relê registros, não cria item/Transação/classificação e NÃO liga o filtro.
 * Nenhuma saída expõe conta, agência, valores, nomes de arquivo ou ids completos: só contagens e estados.
 */

const TAMANHO_MAXIMO_BYTES = 25 * 1024 * 1024
const PADRAO_IMPRESSAO = /^[0-9a-f]{32}$/

export class EntradaManutencaoSantanderInvalidaError extends Error {
  constructor() {
    super('pedido inválido')
    this.name = 'EntradaManutencaoSantanderInvalidaError'
  }
}

function validarBytes(bruto: unknown): Uint8Array {
  if (typeof bruto !== 'object' || bruto === null) throw new EntradaManutencaoSantanderInvalidaError()
  const { bytes } = bruto as Record<string, unknown>
  if (!(bytes instanceof Uint8Array) || bytes.length === 0 || bytes.length > TAMANHO_MAXIMO_BYTES) throw new EntradaManutencaoSantanderInvalidaError()
  return bytes
}

export function validarPreviaManutencaoSantanderInput(bruto: unknown): PreviaManutencaoSantanderInput {
  return { bytes: validarBytes(bruto) }
}

export function validarExecutarManutencaoSantanderInput(bruto: unknown): ExecutarManutencaoSantanderInput {
  const bytes = validarBytes(bruto)
  const { impressaoEsperada, confirmar } = bruto as Record<string, unknown>
  if (typeof impressaoEsperada !== 'string' || !PADRAO_IMPRESSAO.test(impressaoEsperada)) throw new EntradaManutencaoSantanderInvalidaError()
  if (confirmar !== true) throw new EntradaManutencaoSantanderInvalidaError()
  return { bytes, impressaoEsperada, confirmar: true }
}

const sha = (dado: string | Buffer) => createHash('sha256').update(dado).digest('hex')

interface Diagnostico {
  documentoId: string
  previa: PreviaBackfillSantander
  documentoConfere: boolean
  impressao: string
  prontidao: ProntidaoFiltroSantander
}

/** Estado relevante ao backfill (e só ele): ids documentais (hash), situações e o estado dos escopos já gravados. */
async function diagnosticar(db: Kysely<Database>, bytes: Uint8Array, chave: Uint8Array): Promise<Diagnostico> {
  const documentoId = identificarDocumentoFisico(bytes).id
  const previa = await previaBackfillEscopoSantander(db, fonteBytesPorHash([bytes]), chave)
  const escopos = await db.selectFrom('extrato_santander_escopo').select(['documento_fisico_id', 'estado', 'versao']).orderBy('documento_fisico_id').execute()
  const documentoConfere = previa.itens.some((i) => i.documentoFisicoId === documentoId && i.situacao === 'elegivel')
  const impressao = sha(
    JSON.stringify({ d: documentoId, i: previa.itens.map((i) => [i.documentoFisicoId, i.situacao, i.motivos]).sort(), e: escopos.map((e) => [e.documento_fisico_id, e.estado, e.versao]), id: previa.identidade })
  ).slice(0, 32)
  return { documentoId, previa, documentoConfere, impressao, prontidao: await avaliarProntidaoFiltroSantander(db) }
}

const EFEITO_ESPERADO = [
  'Será criado um backup verificado do banco antes de qualquer gravação.',
  'Será registrada a cobertura (conta e mês) deste extrato e avaliado qual extrato vale no mês.',
  'Nenhuma movimentação, classificação, decisão ou total será criado, alterado ou apagado.',
  'O filtro financeiro continua desligado.'
]

export async function previaManutencaoSantander(db: Kysely<Database>, bytes: Uint8Array, chave: Uint8Array | undefined): Promise<PreviaManutencaoSantanderIpc> {
  const base = { semEscopo: 0, elegiveis: 0, bloqueados: 0, prontidao: { semEscopo: 0, naoAvaliados: 0, emConflito: 0, decisoesEmDocumentoNaoVigente: 0 } }
  if (chave === undefined) {
    return { ...base, estado: 'chave-ausente', documentoConfere: false, mensagem: 'A chave desta instalação não está disponível. Nada foi alterado.', efeitoEsperado: [] }
  }
  try {
    const d = await diagnosticar(db, bytes, chave)
    const comum = { semEscopo: d.previa.totalSemEscopo, elegiveis: d.previa.elegiveis, bloqueados: d.previa.bloqueados, prontidao: d.prontidao }
    if (!ingestaoPermitida(d.previa.identidade)) {
      const incompativel = d.previa.identidade === 'chave-incompativel'
      return {
        ...comum,
        estado: incompativel ? 'chave-incompativel' : 'identidade-indisponivel',
        documentoConfere: false,
        mensagem: incompativel
          ? 'A chave desta instalação não corresponde a este banco (par banco/chave incompatível). Nada foi alterado.'
          : 'A identidade de contas deste banco não está disponível para esta operação. Nada foi alterado.',
        efeitoEsperado: []
      }
    }
    if (d.previa.totalSemEscopo === 0) {
      return { ...comum, estado: 'nada-a-fazer', documentoConfere: false, mensagem: 'Nenhum extrato Santander está sem cobertura registrada. Não há nada a fazer.', efeitoEsperado: [] }
    }
    const item = d.previa.itens.find((i) => i.documentoFisicoId === d.documentoId)
    if (item === undefined) {
      return { ...comum, estado: 'documento-nao-confere', documentoConfere: false, mensagem: 'Este arquivo não corresponde a nenhum extrato Santander importado sem cobertura registrada. Nada foi alterado.', efeitoEsperado: [] }
    }
    if (item.situacao !== 'elegivel') {
      return { ...comum, estado: 'bloqueada', documentoConfere: false, mensagem: 'Este extrato não pôde ser lido com segurança para registrar a cobertura. Nada foi alterado.', efeitoEsperado: [] }
    }
    return { ...comum, estado: 'pronta', documentoConfere: true, mensagem: 'O arquivo confere com um extrato já importado. Confirme para registrar a cobertura.', efeitoEsperado: EFEITO_ESPERADO, impressao: d.impressao }
  } catch {
    return { ...base, estado: 'erro', documentoConfere: false, mensagem: 'Não foi possível conferir agora. Nada foi alterado.', efeitoEsperado: [] }
  }
}

/** Tabelas que o backfill escreve de propósito; todas as demais precisam ficar IDÊNTICAS. */
const TABELAS_ESCRITAS_PELO_BACKFILL = new Set([
  'extrato_santander_escopo',
  'extrato_santander_escopo_historico',
  'identidade_conta_referencia',
  'vigencia_santander_decisao',
  'vigencia_santander_decisao_historico',
  'schema_migrations',
  'app_meta'
])

function impressoesTabelas(sqlite: BetterSqlite3.Database, ignorar: ReadonlySet<string> = TABELAS_ESCRITAS_PELO_BACKFILL): Record<string, string> {
  const nomes = (sqlite.prepare("SELECT name FROM sqlite_master WHERE type='table' AND name NOT LIKE 'sqlite_%' ORDER BY name").all() as { name: string }[]).map((t) => t.name)
  const saida: Record<string, string> = {}
  for (const t of nomes.filter((n) => !ignorar.has(n))) {
    const linhas = sqlite.prepare(`SELECT * FROM "${t}" ORDER BY rowid`).all()
    saida[t] = `${linhas.length}:${sha(JSON.stringify(linhas))}`
  }
  return saida
}

/** Impressão dos NÚMEROS (Financeiro por mês + Home), sem o estado informativo de vigência. */
async function impressaoNumeros(db: Kysely<Database>): Promise<string> {
  const meses = await listarMesesFinanceiroDisponiveis(db)
  const fin = []
  for (const m of meses) {
    const f = await obterFinanceiroMensal(db, m)
    fin.push([m, f.temCobertura, f.fluxo, f.despesasPorCategoria, f.outrasMovimentacoes])
  }
  const h = await obterResumoHome(db)
  const home = [
    h.documentosProcessados,
    h.movimentacoesConfirmadas,
    h.entradasObservadas,
    h.entradasValor,
    h.saidasObservadas,
    h.saidasValor,
    h.salarioIdentificado,
    h.distribuicaoCategorias,
    h.distribuicaoOutrasMovimentacoes
  ]
  return sha(JSON.stringify([fin, home]))
}

export interface AmbienteManutencaoSantander {
  db: Kysely<Database>
  sqlite: BetterSqlite3.Database
  /** Pasta onde ficam os backups (criada se preciso), ao lado do banco. */
  diretorioBackup: string
  /** Arquivo SELADO da chave da instalação: copiado junto do backup (nunca lido como texto). */
  arquivoChave?: string
  /** Relógio injetável (nome do backup). */
  agora?: () => Date
  /** Injeção de falha (testes): chamado com a cópia recém-criada, antes da verificação. */
  aposCopiar?: (caminhoCopia: string) => void
}

/** Backup pré-backfill: mesmo mecanismo verificável do pré-migração (integridade, todas as tabelas iguais, chave selada copiada junto). */
async function criarBackupVerificado(amb: AmbienteManutencaoSantander): Promise<BackupBanco | null> {
  try {
    return await criarBackupVerificadoDoBanco(amb.sqlite, {
      diretorio: amb.diretorioBackup,
      prefixo: 'aureon-antes-backfill-santander',
      arquivoChave: amb.arquivoChave,
      agora: amb.agora,
      aposCopiar: amb.aposCopiar
    })
  } catch {
    return null
  }
}

function recusa(motivo: Extract<ResultadoManutencaoSantanderIpc, { resultado: 'recusado' }>['motivo'], mensagem: string): ResultadoManutencaoSantanderIpc {
  return { resultado: 'recusado', motivo, mensagem }
}

/**
 * Executa o backfill do documento apresentado. Ordem: confirmação → chave → 1ª revalidação (hash e estado) → backup
 * verificável → 2ª revalidação IMEDIATAMENTE antes de gravar → backfill → verificação pós (idempotência, prontidão,
 * tabelas e totais iguais). Qualquer divergência antes da gravação encerra SEM gravar.
 */
export async function executarManutencaoSantander(
  amb: AmbienteManutencaoSantander,
  bytes: Uint8Array,
  chave: Uint8Array | undefined,
  input: { impressaoEsperada: string; confirmar: boolean }
): Promise<ResultadoManutencaoSantanderIpc> {
  if (input.confirmar !== true) return recusa('sem-confirmacao', 'É preciso confirmar explicitamente. Nada foi alterado.')
  if (chave === undefined) return recusa('chave-ausente', 'A chave desta instalação não está disponível. Nada foi alterado.')
  try {
    const revalidar = async (): Promise<ResultadoManutencaoSantanderIpc | null> => {
      const d = await diagnosticar(amb.db, bytes, chave)
      if (!ingestaoPermitida(d.previa.identidade)) {
        return recusa(d.previa.identidade === 'chave-incompativel' ? 'chave-incompativel' : 'identidade-indisponivel', 'A chave desta instalação não corresponde a este banco. Nada foi alterado.')
      }
      if (!d.documentoConfere) return recusa('documento-nao-confere', 'Este arquivo não confere mais com um extrato pendente. Nada foi alterado.')
      if (d.impressao !== input.impressaoEsperada) return recusa('estado-mudou', 'O estado mudou desde a conferência. Confira novamente. Nada foi alterado.')
      return null
    }
    const antes1 = await revalidar()
    if (antes1 !== null) return antes1

    const backup = await criarBackupVerificado(amb)
    if (backup === null) return recusa('backup-falhou', 'Não foi possível criar um backup verificado. Nada foi alterado.')

    const antes2 = await revalidar() // imediatamente antes de gravar
    if (antes2 !== null) return antes2

    const tabelasAntes = impressoesTabelas(amb.sqlite)
    const numerosAntes = await impressaoNumeros(amb.db)

    const r = await executarBackfillEscopoSantander(amb.db, fonteBytesPorHash([bytes]), chave, { confirmarBancoDescartavel: true })
    const repetida = await executarBackfillEscopoSantander(amb.db, fonteBytesPorHash([bytes]), chave, { confirmarBancoDescartavel: true })
    const prontidao = await avaliarProntidaoFiltroSantander(amb.db)
    const tabelasIguais = JSON.stringify(impressoesTabelas(amb.sqlite)) === JSON.stringify(tabelasAntes)
    const totaisIguais = (await impressaoNumeros(amb.db)) === numerosAntes
    const idempotente = repetida.gravados === 0
    const ok = r.falhasGravacao.length === 0 && r.gravados > 0 && idempotente && tabelasIguais && totaisIguais
    return {
      resultado: ok ? 'concluido' : 'verificacao-falhou',
      mensagem: ok
        ? 'Cobertura registrada e verificada. Nenhum total, movimentação ou classificação foi alterado.'
        : 'A gravação terminou, mas a verificação encontrou divergência. Use o backup para restaurar.',
      gravados: r.gravados,
      falhas: r.falhasGravacao.length,
      idempotente,
      movimentacoesEClassificacoesIguais: tabelasIguais,
      totaisIguais,
      vigencia: r.vigencia,
      prontidao,
      backup: { criado: true, verificado: true, arquivo: backup.arquivo, hash: backup.sha256.slice(0, 16), chaveInstalacao: backup.chaveInstalacao }
    }
  } catch {
    return recusa('erro', 'Não foi possível concluir. Verifique o estado e, se necessário, use o backup.')
  }
}
