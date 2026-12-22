import type { Kysely } from 'kysely'
import type { Database } from '../persistence/schema.js'
import {
  buscarEquivalentesNoRegime,
  separarBloqueadosSantanderNoLote,
  separarBloqueadosItauNoLote,
  type MotivoBloqueioSantanderLote,
  type MotivoBloqueioItauLote
} from '../persistence/repositorio-consulta.js'
import { resolverOpcoesLeitura, type RegimeLeitura } from './regime-leitura-santander.js'
import { corrigirClassificacao, obterOrigemClassificacao } from '../persistence/repositorio-classificacao.js'
import { obterDadosAprendizadoTransacoes } from '../persistence/repositorio-consulta.js'
import { derivarPadrao, identidadeDoPadrao } from '../domain/aprendizado-classificacao-transacao.js'
import { montarEventoParaAprendizado } from './aprendizado-despesas.js'
import type { AcoesCorrecaoClassificacao } from '../domain/classificacao.js'

/**
 * Classificação em lote (correção pós-demo, item 10) — UX segura para
 * descrições normalizadas idênticas (ex.: 4× "BB Consórcio - Prestação").
 * Nunca aplica sozinho: o chamador (IPC) SEMPRE exige confirmação explícita
 * do usuário antes de invocar `aplicarClassificacaoEmLote`. Cada item passa
 * pelo MESMO `corrigirClassificacao` usado pela correção manual individual
 * — versão própria lida na hora, histórico individual registrado, nunca um
 * UPDATE em massa. Nunca confundido com C4 (aprendizado automático futuro,
 * não implementado): aqui não há regra nova aprendida, só a MESMA decisão
 * humana explícita replicada a pedido do próprio usuário.
 */

export interface ResultadoBuscaEquivalentes {
  ids: number[]
  quantidade: number
  /** Movimentação de origem (Santander ou Itaú) e o regime de vigência não a enxerga: nenhum lote é oferecido. */
  bloqueio: MotivoBloqueioSantanderLote | MotivoBloqueioItauLote | null
  /** Equivalentes Santander deixados de fora pelo regime (não vigente, conflito, sem escopo ou indeterminado). */
  santanderForaDoLote: number
  /** Compras Itaú equivalentes deixadas de fora pelo regime (não vigente, sem escolha ou indeterminado). */
  itauForaDoLote: number
}

/**
 *  (pós-homologação 2027): a descrição normalizada sozinha casava "PIX ENVIADO" com contrapartes diferentes. A oferta passa a usar a MESMA identidade do aprendizado
 * (origem + sentido + texto = descrição + complemento): só entra quem tem a identidade da origem, e uma origem de texto genérico, de complemento truncado ou de sentido
 * não classificável não oferece nada (nunca se generaliza uma decisão sem contraparte identificável). Só REDUZ a oferta; nada passa a ser aplicado sem confirmação.
 */
async function refinarPelaChaveDoAprendizado(db: Kysely<Database>, origemId: number, candidatos: readonly number[]): Promise<number[]> {
  if (candidatos.length === 0) return []
  const dados = await obterDadosAprendizadoTransacoes(db, [origemId, ...candidatos])
  const daOrigem = dados.get(origemId)
  if (!daOrigem) return []
  const padraoOrigem = derivarPadrao(montarEventoParaAprendizado(daOrigem))
  if (!padraoOrigem.elegivel) return []
  const identidade = identidadeDoPadrao(padraoOrigem)
  return candidatos.filter((id) => {
    const d = dados.get(id)
    if (!d) return false
    const p = derivarPadrao(montarEventoParaAprendizado(d))
    return p.elegivel && identidadeDoPadrao(p) === identidade
  })
}

/**
 * O lote respeita o MESMO regime de vigência de Movimentações (`regime`): nunca encontra transação Santander/
 * Itaú de documento não vigente, e sem escolha ou falha da guarda o lote fica bloqueado com o motivo.
 */
export async function buscarEquivalentesParaLote(db: Kysely<Database>, entidadeDefinitivaId: number, regime: RegimeLeitura = {}): Promise<ResultadoBuscaEquivalentes> {
  const busca = await buscarEquivalentesNoRegime(db, entidadeDefinitivaId, await resolverOpcoesLeitura(db, regime))
  const ids = await refinarPelaChaveDoAprendizado(db, entidadeDefinitivaId, busca.ids)
  return { ids, quantidade: ids.length, bloqueio: busca.bloqueio, santanderForaDoLote: busca.santanderForaDoLote, itauForaDoLote: busca.itauForaDoLote }
}

export interface ResultadoAplicacaoLote {
  aplicados: number
  ignorados: number
  idsAplicados: number[]
  /** Ids que o regime de vigência não permite alterar (Santander + Itaú): nada foi escrito neles. */
  bloqueados: number
  bloqueio: MotivoBloqueioSantanderLote | MotivoBloqueioItauLote | null
}

/**
 * Aplica as MESMAS ações de correção a cada id da lista — nunca reaproveita
 * a versão do item de origem (cada candidata tem sua própria versão lida
 * agora, nunca a versão do item original). Uma candidata que passou a ter
 * classificação manual entre a busca e a aplicação (corrida real) é
 * silenciosamente pulada, nunca sobrescrita — precedência manual é
 * absoluta mesmo dentro de um lote já confirmado pelo usuário.
 */
export async function aplicarClassificacaoEmLote(
  db: Kysely<Database>,
  entidadeDefinitivaIds: readonly number[],
  acoes: AcoesCorrecaoClassificacao,
  regime: RegimeLeitura = {}
): Promise<ResultadoAplicacaoLote> {
  const idsAplicados: number[] = []
  let ignorados = 0
  // Revalida no momento de escrever (o regime pode ter mudado desde a busca): Santander/Itaú fora do regime nunca é alterado.
  const opcoes = await resolverOpcoesLeitura(db, regime)
  const santander = await separarBloqueadosSantanderNoLote(db, entidadeDefinitivaIds, opcoes)
  const itau = await separarBloqueadosItauNoLote(db, santander.permitidos, opcoes)
  const permitidos = itau.permitidos
  const bloqueados = [...santander.bloqueados, ...itau.bloqueados]
  const motivo = santander.motivo ?? itau.motivo

  for (const id of permitidos) {
    const atual = await obterOrigemClassificacao(db, id)
    if (atual.origem === 'manual') {
      ignorados++
      continue
    }
    // Defesa em profundidade: `permitidos` já passou por `separarBloqueadosItauNoLote` acima, mas a escrita
    // revalida DE NOVO dentro da própria transação de `corrigirClassificacao` (nunca confia só no filtro prévio).
    const resultado = await corrigirClassificacao(db, id, atual.versao, acoes, undefined, {
      filtroVigenciaItauAtivo: regime.filtroVigenciaItau === true,
      filtroVigenciaSantanderAtivo: regime.filtroVigenciaSantander === true
    })
    if (resultado.sucesso) {
      idsAplicados.push(id)
    } else {
      ignorados++
    }
  }

  return { aplicados: idsAplicados.length, ignorados, idsAplicados, bloqueados: bloqueados.length, bloqueio: motivo }
}
