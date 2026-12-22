import type { Kysely } from 'kysely'
import type { Database } from '../persistence/schema.js'
import { avaliarProntidaoFiltroSantander } from '../persistence/repositorio-escopo-extrato-santander.js'
import { gateSolicitadoEmTeste } from './regime-gate.js'

/**
 * Ativação do filtro por vigência Santander. O filtro em si vive na fonte
 * compartilhada das leituras (`OpcoesLeituraTransacoes`); aqui só se decide se o regime é ATIVO — e, uma vez ativo,
 * ele NUNCA volta em silêncio ao regime sem filtro (que somaria extratos duplicados):
 *
 * - **Produção** vale a constante `ATIVACAO_EM_PRODUCAO_LIBERADA` — hoje `true`: o filtro está LIGADO. Só voltaria a `false` numa
 *   fatia própria e aprovada (nunca por variável de ambiente). A guarda de prontidão (`avaliarProntidaoFiltroSantander`) foi o
 *   pré-requisito de virar a constante, conferido no procedimento de rollout.
 * - **Modo de teste SEM override** (`AUREON_FILTRO_VIGENCIA_SANTANDER` não definida): MESMO padrão da produção (ligado) — regra única
 *   em `regime-gate.ts`. **Com override explícito** (banco descartável): `ativo` liga; qualquer outro valor definido (inclusive vazio
 *   ou `desligado`) desliga, para exercitar o regime sem filtro.
 * - **Regime ativo**: a guarda é avaliada a cada leitura e o resultado é DECLARADO em `guarda`:
 *   `pronta`; `bloqueada` (algo pendente — conflito, sem escopo, não avaliado, correção não reconhecida: já declarado por
 *   mês, e o filtro continua excluindo o que não é vigente); `indeterminada` (a guarda falhou ao ler): o regime não pode
 *   ser confirmado seguro, então NENHUMA transação Santander é lida (`santanderIndeterminado`), as demais instituições
 *   ficam como dado parcial e o estado é indeterminado — nunca o regime sem filtro, nunca zero confirmado.
 */
export const ATIVACAO_EM_PRODUCAO_LIBERADA = true

export const NOME_VARIAVEL_FILTRO_VIGENCIA_SANTANDER = 'AUREON_FILTRO_VIGENCIA_SANTANDER'

export type GuardaFiltroVigencia = 'pronta' | 'bloqueada' | 'indeterminada'

export type ModoFiltroVigenciaSantander =
  | { ativo: true; guarda: GuardaFiltroVigencia; santanderIndeterminado: boolean }
  | { ativo: false; motivo: 'producao-bloqueada' | 'nao-solicitado' }

export type RegimeDeLeitura = 'sem-filtro' | 'filtro-ativo' | 'santander-indeterminado'

/** Qual regime a consulta realmente usa (para teste e diagnóstico — sem dado financeiro). */
export function descreverRegimeDeLeitura(modo: ModoFiltroVigenciaSantander): RegimeDeLeitura {
  if (!modo.ativo) return 'sem-filtro'
  return modo.santanderIndeterminado ? 'santander-indeterminado' : 'filtro-ativo'
}

export const FILTRO_VIGENCIA_DESLIGADO: ModoFiltroVigenciaSantander = { ativo: false, motivo: 'nao-solicitado' }

export interface EntradaModoFiltroVigencia {
  /** `AUREON_TEST_MODE === 'true'`: banco descartável explícito garantido por `resolveDatabasePath`. */
  modoTeste: boolean
  /** Valor da variável de ambiente (só em modo de teste): `undefined` = padrão da produção; `ativo` liga; qualquer outro valor definido desliga. */
  solicitacao?: string | undefined
  /** Injetável só para provar o comportamento futuro; produção usa a constante. */
  ativacaoEmProducaoLiberada?: boolean
}

async function avaliarGuarda(db: Kysely<Database>): Promise<GuardaFiltroVigencia> {
  try {
    return (await avaliarProntidaoFiltroSantander(db)).pronto ? 'pronta' : 'bloqueada'
  } catch {
    console.error('[aureon] não foi possível avaliar a guarda do filtro de vigência Santander.')
    return 'indeterminada'
  }
}

async function regimeAtivo(db: Kysely<Database>): Promise<ModoFiltroVigenciaSantander> {
  const guarda = await avaliarGuarda(db)
  return { ativo: true, guarda, santanderIndeterminado: guarda === 'indeterminada' }
}

export async function resolverModoFiltroVigenciaSantander(db: Kysely<Database>, entrada: EntradaModoFiltroVigencia): Promise<ModoFiltroVigenciaSantander> {
  if (entrada.modoTeste) {
    return gateSolicitadoEmTeste(entrada.solicitacao, entrada.ativacaoEmProducaoLiberada ?? ATIVACAO_EM_PRODUCAO_LIBERADA) ? regimeAtivo(db) : FILTRO_VIGENCIA_DESLIGADO
  }
  if (!(entrada.ativacaoEmProducaoLiberada ?? ATIVACAO_EM_PRODUCAO_LIBERADA)) return { ativo: false, motivo: 'producao-bloqueada' }
  return regimeAtivo(db)
}
