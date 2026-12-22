import { createHash } from 'node:crypto'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import BetterSqlite3 from 'better-sqlite3'
import type { Kysely } from 'kysely'
import type { Database } from '../persistence/schema.js'
import { criarBackupVerificadoDoBanco, impressaoTabelas, type BackupBanco } from '../persistence/backup-banco.js'
import { closeDatabase, openDatabase } from '../persistence/database.js'
import { listarMesesFinanceiroDisponiveis } from './financeiro-mensal.js'
import { obterFinanceiroMensalSeguro } from './leitura-segura.js'
import { recalcularDerivados } from './recalcular-derivados.js'
import type { RegimeLeitura } from './regime-leitura-santander.js'

/**
 * Manutenção CONFIRMADA do reparo de provas (pós-homologação 2027, S4 /): perfis gerados antes da correção têm provas de transferência calculadas sobre lançamentos
 * Santander fora da vigência, e Entradas/Saídas de meses passados distorcidas. O reparo recalcula as provas e a finalidade pelo regime de leitura. Disciplina
 * prévia (numa CÓPIA descartável — o mesmo código, sem tocar o perfil) → confirmação explícita → 1ª revalidação → backup verificável → 2ª revalidação → execução sob a barreira
 * → 2ª execução (zero efeito) → verificação (tabelas fora do escopo iguais por hash; meses inalterados; classificações MANUAIS intocadas).
 * NUNCA roda sozinho e não é ligado a nenhum canal/tela nesta entrega: só o harness e o teste a executam (nenhum perfil real).
 */
export interface AmbienteReparoProvas {
  db: Kysely<Database>
  sqlite: BetterSqlite3.Database
  chaveIdentidadeConta: Uint8Array
  regime: RegimeLeitura
  diretorioBackup: string
  arquivoChave?: string
  agora?: () => Date
  /** Roda o recálculo sob a barreira de derivação; devolve `true` se concluiu. Sem barreira (testes de unidade), roda direto. */
  executarDerivacao?: (origem: string, derivar: () => Promise<void>) => Promise<boolean>
  /** Pasta para a cópia descartável da prévia (apagada ao fim). Padrão: temporária do SO. */
  diretorioTemporario?: string
}

export interface MesPreviaReparo { ano: number; mes: number; entradasAntes: string; entradasDepois: string; saidasAntes: string; saidasDepois: string }
export interface PreviaReparoProvas {
  nadaAFazer: boolean
  impressao: string
  provas: { adicionadas: number; removidas: number; mantidas: number }
  lancamentosReclassificados: number
  mesesAlterados: MesPreviaReparo[]
  /** O reparo só toca provas, finalidade e classificações AUTOMÁTICAS; decisões manuais permanecem (verificado na execução). */
  decisoesManuaisPreservadas: true
}

/** Tabelas que o recálculo PODE gravar (derivado). Tudo o mais tem de ficar idêntico por hash. */
export const TABELAS_DO_REPARO: ReadonlySet<string> = new Set([
  'transferencia_propria_prova', 'transferencia_propria_presuncao', 'transferencia_entre_titulares_prova', 'transferencia_entre_titulares_identificada', 'finalidade_nao_identificada',
  'classificacao_financeira', 'classificacao_historico', 'natureza_provada', 'derivacao_pendente'
])

const TABELAS_PARA_IMPRESSAO = ['transferencia_propria_prova', 'transferencia_propria_presuncao', 'transferencia_entre_titulares_prova', 'transferencia_entre_titulares_identificada', 'classificacao_financeira', 'finalidade_nao_identificada']
/** Carimbos de data/hora variam a cada rodada sem mudar o conteúdo financeiro: ficam fora da impressão. */
const semCarimbos = (l: Record<string, unknown>) => Object.fromEntries(Object.entries(l).filter(([k]) => !/(_em|_at)$/.test(k)))
const sha = (v: unknown) => createHash('sha256').update(JSON.stringify(v)).digest('hex')

async function totaisPorMes(db: Kysely<Database>, regime: RegimeLeitura): Promise<Map<string, { e: string; s: string }>> {
  const mapa = new Map<string, { e: string; s: string }>()
  for (const m of await listarMesesFinanceiroDisponiveis(db)) {
    const f: any = await obterFinanceiroMensalSeguro(db, { ano: m.ano, mes: m.mes }, regime)
    mapa.set(`${m.ano}-${m.mes}`, { e: String(f.fluxo?.entradasValor ?? ''), s: String(f.fluxo?.saidasValor ?? '') })
  }
  return mapa
}

function fora(sqlite: BetterSqlite3.Database): Record<string, { n: number; fp: string }> {
  const t = impressaoTabelas(sqlite)
  for (const nome of Object.keys(t)) if (TABELAS_DO_REPARO.has(nome)) delete t[nome]
  return t
}

function manuais(sqlite: BetterSqlite3.Database): string {
  // Classificações por decisão humana: nunca mudam. A coluna de origem varia entre versões; compara a linha inteira das que NÃO são do motor.
  const cols = (sqlite.prepare('PRAGMA table_info(classificacao_financeira)').all() as { name: string }[]).map((c) => c.name)
  const col = ['origem', 'fonte', 'decidido_por'].find((c) => cols.includes(c))
  const linhas = col ? sqlite.prepare(`SELECT * FROM classificacao_financeira WHERE "${col}" LIKE '%manual%' OR "${col}" LIKE '%usuario%' OR "${col}" LIKE '%humana%' ORDER BY 1`).all() : []
  return sha(linhas)
}

/** Prévia: aplica o MESMO recálculo numa cópia descartável do banco e compara. Não escreve no perfil. */
export async function previaReparoProvas(amb: AmbienteReparoProvas): Promise<PreviaReparoProvas> {
  const pasta = mkdtempSync(path.join(amb.diretorioTemporario ?? tmpdir(), 'aureon-previa-'))
  const copia = path.join(pasta, 'copia.db')
  try {
    const antes = await totaisPorMes(amb.db, amb.regime)
    await amb.sqlite.backup(copia)
    const o = openDatabase(copia)
    try {
      const hashDerivadas = () => sha(TABELAS_PARA_IMPRESSAO.map((t) => o.sqlite.prepare(`SELECT * FROM ${t} ORDER BY 1,2`).all().map((l) => semCarimbos(l as Record<string, unknown>))))
      const hashAntes = hashDerivadas()
      const r = await recalcularDerivados(o.db, amb.chaveIdentidadeConta, amb.regime, { reclassificarTodas: true })
      const hashDepois = hashDerivadas()
      const depois = await totaisPorMes(o.db, amb.regime)
      const meses: MesPreviaReparo[] = []
      for (const [k, a] of antes) {
        const d = depois.get(k)
        if (d && (d.e !== a.e || d.s !== a.s)) { const [ano, mes] = k.split('-').map(Number); meses.push({ ano: ano!, mes: mes!, entradasAntes: a.e, entradasDepois: d.e, saidasAntes: a.s, saidasDepois: d.s }) }
      }
      const provas = { adicionadas: (r?.provadas ?? 0) + (r?.presumidas ?? 0), removidas: (r?.desfeitas ?? 0) + (r?.presuncoesDesfeitas ?? 0), mantidas: r?.mantidas ?? 0 }
      const nadaAFazer = hashAntes === hashDepois && meses.length === 0
      const impressao = sha({ hashAntes, hashDepois, meses, provas }).slice(0, 32)
      return { nadaAFazer, impressao, provas, lancamentosReclassificados: r?.reclassificadas ?? 0, mesesAlterados: meses, decisoesManuaisPreservadas: true }
    } finally { await closeDatabase(o) }
  } finally { rmSync(pasta, { recursive: true, force: true }) }
}

export type MotivoRecusaReparo = 'sem-confirmacao' | 'nada-a-fazer' | 'estado-mudou' | 'backup-falhou' | 'erro'
export type ResultadoReparoProvas =
  | { resultado: 'recusado'; motivo: MotivoRecusaReparo }
  | {
      resultado: 'concluido' | 'verificacao-falhou'
      previa: PreviaReparoProvas
      /** Segunda execução: nenhuma tabela e nenhum total mudou. */
      semNovoEfeito: boolean
      outrasTabelasIguais: boolean
      manuaisIntactas: boolean
      mesesFinais: boolean
      backup: { arquivo: string; caminho: string; sha256: string; tabelas: number }
    }

export async function executarReparoProvas(amb: AmbienteReparoProvas, entrada: { confirmar: boolean; impressaoEsperada: string }): Promise<ResultadoReparoProvas> {
  if (entrada.confirmar !== true) return { resultado: 'recusado', motivo: 'sem-confirmacao' }
  try {
    const revalidar = async (): Promise<ResultadoReparoProvas | PreviaReparoProvas> => {
      const p = await previaReparoProvas(amb)
      if (p.nadaAFazer) return { resultado: 'recusado', motivo: 'nada-a-fazer' }
      if (p.impressao !== entrada.impressaoEsperada) return { resultado: 'recusado', motivo: 'estado-mudou' }
      return p
    }
    const v1 = await revalidar()
    if ('resultado' in v1) return v1
    let backup: BackupBanco
    try {
      backup = await criarBackupVerificadoDoBanco(amb.sqlite, { diretorio: amb.diretorioBackup, prefixo: 'aureon-antes-reparo-provas', arquivoChave: amb.arquivoChave, agora: amb.agora })
    } catch { return { resultado: 'recusado', motivo: 'backup-falhou' } }
    const v2 = await revalidar() // imediatamente antes de gravar
    if ('resultado' in v2) return v2

    const foraAntes = fora(amb.sqlite)
    const manuaisAntes = manuais(amb.sqlite)
    const derivar = async () => { await recalcularDerivados(amb.db, amb.chaveIdentidadeConta, amb.regime, { reclassificarTodas: true }) }
    const concluiu = amb.executarDerivacao ? await amb.executarDerivacao('reparo-provas', derivar) : (await derivar(), true)
    const totais1 = await totaisPorMes(amb.db, amb.regime)
    const derivadasAntes2 = impressaoTabelas(amb.sqlite)
    // Segunda execução: tem de ser neutra (nenhuma tabela, nenhum total).
    const concluiu2 = amb.executarDerivacao ? await amb.executarDerivacao('reparo-provas', derivar) : (await derivar(), true)
    const derivadasDepois2 = impressaoTabelas(amb.sqlite)
    const totais2 = await totaisPorMes(amb.db, amb.regime)
    const semNovoEfeito = concluiu2 && sha(Object.fromEntries(Object.entries(derivadasAntes2).filter(([k]) => k !== 'derivacao_pendente'))) === sha(Object.fromEntries(Object.entries(derivadasDepois2).filter(([k]) => k !== 'derivacao_pendente'))) && sha([...totais1]) === sha([...totais2])
    const outrasTabelasIguais = sha(foraAntes) === sha(fora(amb.sqlite))
    const manuaisIntactas = manuaisAntes === manuais(amb.sqlite)
    const mesesFinais = previaMesesConferem(v2, totais1)
    const ok = concluiu && semNovoEfeito && outrasTabelasIguais && manuaisIntactas && mesesFinais
    return { resultado: ok ? 'concluido' : 'verificacao-falhou', previa: v2, semNovoEfeito, outrasTabelasIguais, manuaisIntactas, mesesFinais, backup: { arquivo: backup.arquivo, caminho: backup.caminho, sha256: backup.sha256, tabelas: Object.keys(backup.tabelas).length } }
  } catch {
    return { resultado: 'recusado', motivo: 'erro' }
  }
}

/** Os meses alterados na prévia terminam exatamente com os totais previstos. */
function previaMesesConferem(previa: PreviaReparoProvas, totais: Map<string, { e: string; s: string }>): boolean {
  return previa.mesesAlterados.every((m) => { const t = totais.get(`${m.ano}-${m.mes}`); return t !== undefined && t.e === m.entradasDepois && t.s === m.saidasDepois })
}
