import type { Kysely } from 'kysely'
import type { Database } from '../persistence/schema.js'
import { avaliarProntidaoFiltroItau } from '../persistence/repositorio-escopo-fatura.js'
import { gateSolicitadoEmTeste } from './regime-gate.js'

/**
 * Ativação do filtro por vigência Itaú (mesma trava do Santander
 * `filtro-vigencia-santander.ts`). Constante e variável de ambiente PRÓPRIAS, nunca reaproveitadas: ligar o
 * filtro Itaú nunca liga o Santander e vice-versa.
 *
 * - **Produção** vale a constante `ATIVACAO_EM_PRODUCAO_LIBERADA_ITAU` — hoje `true`: o filtro está LIGADO. Só voltaria
 *   a `false` numa fatia própria e aprovada (nunca por variável de ambiente).
 * - **Modo de teste SEM override** (`AUREON_FILTRO_VIGENCIA_ITAU` não definida): MESMO padrão da produção (ligado) — regra
 *   única em `regime-gate.ts`. **Com override explícito** (banco descartável): `ativo` liga; qualquer outro valor definido
 *   (inclusive vazio ou `desligado`) desliga, para exercitar o regime sem filtro.
 * - **Regime ativo**: a guarda é avaliada a cada leitura e DECLARADA em `guarda`: `pronta`; `bloqueada`
 *   (algo pendente — grupo sem escolha, indeterminado, sem escopo — já declarado no aviso; o filtro
 *   continua excluindo o que não é vigente); `indeterminada` (a guarda falhou ao ler): nenhuma compra Itaú
 *   é lida — nunca o regime sem filtro, nunca zero confirmado.
 */
export const ATIVACAO_EM_PRODUCAO_LIBERADA_ITAU = true

export const NOME_VARIAVEL_FILTRO_VIGENCIA_ITAU = 'AUREON_FILTRO_VIGENCIA_ITAU'

export type GuardaFiltroVigenciaItau = 'pronta' | 'bloqueada' | 'indeterminada'

export type ModoFiltroVigenciaItau =
  | { ativo: true; guarda: GuardaFiltroVigenciaItau; itauIndeterminado: boolean }
  | { ativo: false; motivo: 'producao-bloqueada' | 'nao-solicitado' }

export const FILTRO_VIGENCIA_ITAU_DESLIGADO: ModoFiltroVigenciaItau = { ativo: false, motivo: 'nao-solicitado' }

export interface EntradaModoFiltroVigenciaItau {
  /** `AUREON_TEST_MODE === 'true'`: banco descartável explícito garantido por `resolveDatabasePath`. */
  modoTeste: boolean
  /** Valor da variável de ambiente (só em modo de teste): `undefined` = padrão da produção; `ativo` liga; qualquer outro valor definido desliga. */
  solicitacao?: string | undefined
  /** Injetável só para provar o comportamento futuro; produção usa a constante. */
  ativacaoEmProducaoLiberada?: boolean
}

async function avaliarGuarda(db: Kysely<Database>): Promise<GuardaFiltroVigenciaItau> {
  try {
    return (await avaliarProntidaoFiltroItau(db)).pronto ? 'pronta' : 'bloqueada'
  } catch {
    console.error('[aureon] não foi possível avaliar a guarda do filtro de vigência Itaú.')
    return 'indeterminada'
  }
}

async function regimeAtivo(db: Kysely<Database>): Promise<ModoFiltroVigenciaItau> {
  const guarda = await avaliarGuarda(db)
  return { ativo: true, guarda, itauIndeterminado: guarda === 'indeterminada' }
}

export async function resolverModoFiltroVigenciaItau(db: Kysely<Database>, entrada: EntradaModoFiltroVigenciaItau): Promise<ModoFiltroVigenciaItau> {
  if (entrada.modoTeste) {
    return gateSolicitadoEmTeste(entrada.solicitacao, entrada.ativacaoEmProducaoLiberada ?? ATIVACAO_EM_PRODUCAO_LIBERADA_ITAU) ? regimeAtivo(db) : FILTRO_VIGENCIA_ITAU_DESLIGADO
  }
  if (!(entrada.ativacaoEmProducaoLiberada ?? ATIVACAO_EM_PRODUCAO_LIBERADA_ITAU)) return { ativo: false, motivo: 'producao-bloqueada' }
  return regimeAtivo(db)
}
