import { createHash } from 'node:crypto'
import BetterSqlite3 from 'better-sqlite3'
import type { Kysely } from 'kysely'
import type { Database } from '../persistence/schema.js'
import { preverReprocessamentoPagamentoCartaoSantander, reprocessarPagamentoCartaoSantanderElegivel, type PreviaPagamentoCartaoSantander } from './reprocessar-classificacao-automatica.js'
import { criarBackupVerificadoDoBanco, type BackupBanco } from '../persistence/backup-banco.js'
import { listarMesesFinanceiroDisponiveis } from './financeiro-mensal.js'
import type {
  ExecutarManutencaoReprocessamentoPagamentoInput,
  PreviaManutencaoReprocessamentoPagamentoIpc,
  ResultadoManutencaoReprocessamentoPagamentoIpc
} from './ipc-contract.js'

/**
 * Manutenção PONTUAL do reprocessamento restrito de classificação — só a regra Santander "PAGAMENTO CARTAO
 * CREDITO" (integrado como extensão do mesmo procedimento de rollout). Ao
 * contrário do backfill de escopo, não há arquivo a reapresentar nem chave de identidade: a operação lê e
 * corrige classificação já persistida (`reprocessar-classificacao-automatica.ts`), então a prévia e a
 * revalidação comparam o MESMO cálculo determinístico antes/depois, nunca um hash de arquivo.
 *
 * Mesma disciplina do backfill: confirmação explícita → 1ª revalidação → backup verificável → 2ª revalidação
 * imediatamente antes de gravar → execução → 2ª execução (idempotência) → verificação (tabelas fora do
 * escopo iguais, meses não criados/removidos, prontidão do filtro não muda — o filtro Santander e a
 * reclassificação de pagamento são preocupações independentes). Diferença deliberada em relação ao backfill:
 * o EFEITO ESPERADO aqui inclui mudança de total nos meses afetados (mover uma saída mal classificada para
 * PagamentoFatura, que é excluído do fluxo) — a verificação pós-execução nunca exige "totais iguais", só que
 * NENHUMA outra tabela/mês além do esperado tenha mudado.
 */

export class EntradaManutencaoReprocessamentoPagamentoInvalidaError extends Error {
  constructor() {
    super('pedido inválido')
    this.name = 'EntradaManutencaoReprocessamentoPagamentoInvalidaError'
  }
}

const PADRAO_IMPRESSAO = /^[0-9a-f]{32}$/

export function validarExecutarManutencaoReprocessamentoPagamentoInput(bruto: unknown): ExecutarManutencaoReprocessamentoPagamentoInput {
  if (typeof bruto !== 'object' || bruto === null) throw new EntradaManutencaoReprocessamentoPagamentoInvalidaError()
  const { impressaoEsperada, confirmar } = bruto as Record<string, unknown>
  if (typeof impressaoEsperada !== 'string' || !PADRAO_IMPRESSAO.test(impressaoEsperada)) throw new EntradaManutencaoReprocessamentoPagamentoInvalidaError()
  if (confirmar !== true) throw new EntradaManutencaoReprocessamentoPagamentoInvalidaError()
  return { impressaoEsperada, confirmar: true }
}

const sha = (dado: string | Buffer) => createHash('sha256').update(dado).digest('hex')

interface Diagnostico {
  previa: PreviaPagamentoCartaoSantander
  impressao: string
}

async function diagnosticar(db: Kysely<Database>): Promise<Diagnostico> {
  const previa = await preverReprocessamentoPagamentoCartaoSantander(db)
  const impressao = sha(JSON.stringify(previa)).slice(0, 32)
  return { previa, impressao }
}

const EFEITO_ESPERADO = [
  'Será criado um backup verificado do banco antes de qualquer gravação.',
  'As transações elegíveis (regra Santander "PAGAMENTO CARTAO CREDITO") terão a classificação corrigida para Pagamento de Fatura.',
  'Pagamento de Fatura é excluído de Entradas/Saídas/Resultado: os totais dos meses com transações elegíveis vão refletir essa correção.',
  'Nenhuma movimentação, decisão, cobertura, mês ou classificação manual é criado, alterado ou apagado além disso.'
]

export async function previaManutencaoReprocessamentoPagamento(db: Kysely<Database>): Promise<PreviaManutencaoReprocessamentoPagamentoIpc> {
  try {
    const d = await diagnosticar(db)
    const comum = {
      elegiveis: d.previa.elegiveis,
      manualPreservada: d.previa.manualPreservada,
      impactoFluxoCentavos: d.previa.impactoFluxoCentavos,
      passariamAExcluido: d.previa.passariamAExcluido,
      deixariamDeSerExcluido: d.previa.deixariamDeSerExcluido,
      outrasMudancasForaDoEscopo: d.previa.outrasMudancasForaDoEscopo
    }
    if (d.previa.elegiveis === 0) {
      return { ...comum, estado: 'nada-a-fazer', mensagem: 'Nenhuma transação elegível para esta correção. Não há nada a fazer.', efeitoEsperado: [] }
    }
    return {
      ...comum,
      estado: 'pronta',
      mensagem: `${d.previa.elegiveis} ${d.previa.elegiveis === 1 ? 'transação será reclassificada' : 'transações serão reclassificadas'} para Pagamento de Fatura. Confirme para aplicar.`,
      efeitoEsperado: EFEITO_ESPERADO,
      impressao: d.impressao
    }
  } catch {
    return {
      estado: 'erro',
      elegiveis: 0,
      manualPreservada: 0,
      impactoFluxoCentavos: 0,
      passariamAExcluido: 0,
      deixariamDeSerExcluido: 0,
      outrasMudancasForaDoEscopo: 0,
      mensagem: 'Não foi possível conferir agora. Nada foi alterado.',
      efeitoEsperado: []
    }
  }
}

/** Tabelas que esta operação escreve de propósito; todas as demais precisam ficar IDÊNTICAS. */
const TABELAS_ESCRITAS = new Set(['classificacao_financeira', 'classificacao_historico', 'schema_migrations', 'app_meta'])

function impressoesTabelas(sqlite: BetterSqlite3.Database, ignorar: ReadonlySet<string> = TABELAS_ESCRITAS): Record<string, string> {
  const nomes = (sqlite.prepare("SELECT name FROM sqlite_master WHERE type='table' AND name NOT LIKE 'sqlite_%' ORDER BY name").all() as { name: string }[]).map((t) => t.name)
  const saida: Record<string, string> = {}
  for (const t of nomes.filter((n) => !ignorar.has(n))) {
    const linhas = sqlite.prepare(`SELECT * FROM "${t}" ORDER BY rowid`).all()
    saida[t] = `${linhas.length}:${sha(JSON.stringify(linhas))}`
  }
  return saida
}

/** Só os MESES existentes (nunca os valores) — a correção pode mudar totais de um mês, mas nunca cria/remove mês. */
async function impressaoMeses(db: Kysely<Database>): Promise<string[]> {
  return (await listarMesesFinanceiroDisponiveis(db)).map((m) => `${m.ano}-${m.mes}`)
}

export interface AmbienteManutencaoReprocessamentoPagamento {
  db: Kysely<Database>
  sqlite: BetterSqlite3.Database
  /** Pasta onde ficam os backups (criada se preciso), ao lado do banco. */
  diretorioBackup: string
  /** Arquivo SELADO da chave da instalação: copiado junto do backup quando existir (nunca lido como texto). */
  arquivoChave?: string
  agora?: () => Date
  aposCopiar?: (caminhoCopia: string) => void
}

async function criarBackupVerificado(amb: AmbienteManutencaoReprocessamentoPagamento): Promise<BackupBanco | null> {
  try {
    return await criarBackupVerificadoDoBanco(amb.sqlite, {
      diretorio: amb.diretorioBackup,
      prefixo: 'aureon-antes-reprocessamento-pagamento-santander',
      arquivoChave: amb.arquivoChave,
      agora: amb.agora,
      aposCopiar: amb.aposCopiar
    })
  } catch {
    return null
  }
}

function recusa(
  motivo: Extract<ResultadoManutencaoReprocessamentoPagamentoIpc, { resultado: 'recusado' }>['motivo'],
  mensagem: string
): ResultadoManutencaoReprocessamentoPagamentoIpc {
  return { resultado: 'recusado', motivo, mensagem }
}

/**
 * Executa o reprocessamento restrito. Ordem: confirmação → 1ª revalidação (a prévia ainda vale) → backup
 * verificável → 2ª revalidação IMEDIATAMENTE antes de gravar → execução → 2ª execução (idempotência) →
 * verificação pós (tabelas fora do escopo iguais, meses não criados/removidos). Qualquer divergência antes da
 * gravação encerra SEM gravar.
 */
export async function executarManutencaoReprocessamentoPagamento(
  amb: AmbienteManutencaoReprocessamentoPagamento,
  input: ExecutarManutencaoReprocessamentoPagamentoInput
): Promise<ResultadoManutencaoReprocessamentoPagamentoIpc> {
  if (input.confirmar !== true) return recusa('sem-confirmacao', 'É preciso confirmar explicitamente. Nada foi alterado.')
  try {
    const revalidar = async (): Promise<ResultadoManutencaoReprocessamentoPagamentoIpc | null> => {
      const d = await diagnosticar(amb.db)
      if (d.previa.elegiveis === 0) return recusa('nada-a-fazer', 'Não há mais nada elegível para esta correção. Nada foi alterado.')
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
    const mesesAntes = await impressaoMeses(amb.db)

    const r = await reprocessarPagamentoCartaoSantanderElegivel(amb.db)
    const repetida = await reprocessarPagamentoCartaoSantanderElegivel(amb.db)

    const tabelasDepois = impressoesTabelas(amb.sqlite)
    const mesesDepois = await impressaoMeses(amb.db)
    const outrasTabelasIguais = JSON.stringify(tabelasAntes) === JSON.stringify(tabelasDepois)
    const mesesIguais = JSON.stringify(mesesAntes) === JSON.stringify(mesesDepois)
    const idempotente = repetida.aplicados === 0 && repetida.falhas === 0
    const ok = r.falhas === 0 && r.aplicados > 0 && idempotente && outrasTabelasIguais && mesesIguais

    return {
      resultado: ok ? 'concluido' : 'verificacao-falhou',
      mensagem: ok
        ? 'Reclassificação aplicada e verificada. Nenhuma outra tabela ou mês foi criado, alterado ou apagado.'
        : 'A gravação terminou, mas a verificação encontrou divergência. Use o backup para restaurar.',
      processados: r.processados,
      aplicados: r.aplicados,
      falhas: r.falhas,
      idempotente,
      outrasTabelasIguais,
      mesesIguais,
      backup: { criado: true, verificado: true, arquivo: backup.arquivo, hash: backup.sha256.slice(0, 16), chaveInstalacao: backup.chaveInstalacao }
    }
  } catch {
    return recusa('erro', 'Não foi possível concluir. Verifique o estado e, se necessário, use o backup.')
  }
}
