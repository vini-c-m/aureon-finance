import type { Kysely } from 'kysely'
import type { Database } from '../persistence/schema.js'
import { identificarAtivo } from '../domain/identidade-ativo.js'
import type { AcoesCorrecaoClassificacao } from '../domain/classificacao.js'
import { aplicarCorrecaoClassificacaoNaTransacao } from '../persistence/repositorio-classificacao.js'
import {
  aplicarEscritaRegraAprendidaNaTransacao,
  obterRegraAprendida,
  validarCategoriaNaTaxonomia
} from '../persistence/repositorio-regra-aprendida-patrimonial.js'
import { obterChaveObservadaPosicao } from '../persistence/repositorio-consulta.js'

/**
 * Fecha o fluxo de aplicação da classificação manual patrimonial com
 * aprendizado: correção manual de UMA
 * ocorrência → classificação daquela ocorrência (`origem: 'manual'`,
 * `manual_ocorrencia`) → criação/atualização da regra aprendida
 * correspondente (`app/persistence/repositorio-regra-aprendida-
 * patrimonial.ts`) → futuras ocorrências equivalentes reutilizam essa
 * regra automaticamente (ver `classificar-posicao-por-regra.ts`).
 *
 * As duas escritas (ocorrência + regra aprendida) são a MESMA operação
 * lógica — nunca aceito estado parcial (ocorrência corrigida sem regra
 * aprendida, ou o inverso). Kysely não permite abrir uma transação dentro
 * de outra (`Transaction.transaction()` lança em tempo de execução —
 * auditado explicitamente nesta fatia), então esta função abre UMA única
 * `db.transaction()` e chama as variantes "na transação" de cada
 * repositório (`aplicarCorrecaoClassificacaoNaTransacao`,
 * `aplicarEscritaRegraAprendidaNaTransacao`) — nunca as versões públicas
 * que abririam suas próprias transações. Qualquer falha em qualquer etapa
 * reverte as duas escritas juntas.
 *
 * Só se aplica a Posição (`entidade_definitiva.tipo = 'posicao-observada'`)
 * — nunca a Transacao/Despesas: `obterChaveObservadaPosicao` devolve `null`
 * para qualquer outro tipo, e esta função devolve `nao_e_posicao` sem
 * escrever nada. O IPC genérico de Despesas (`classificacao:corrigir` →
 * `corrigirClassificacaoIpc`) continua chamando `corrigirClassificacao`
 * diretamente, sem aprendizado — nunca esta função.
 */

export class AprendizadoClassificacaoPatrimonialError extends Error {}

export type ResultadoCorrecaoPatrimonialComAprendizado =
  | {
      sucesso: true
      classificacao: { versao: number; alterado: boolean }
      /** `null` quando a posição não tem chave observada utilizável (nunca força identidade) — mesmo critério de `aplicarClassificacaoPatrimonialPorRegra`. */
      regraAprendida: { regraId: number; versao: number; alterado: boolean } | null
    }
  | { sucesso: false; motivo: 'conflito_versao' }
  | { sucesso: false; motivo: 'nao_e_posicao' }

export async function corrigirClassificacaoPatrimonialComAprendizado(
  db: Kysely<Database>,
  entidadeDefinitivaId: number,
  versaoEsperada: number,
  categoria: string,
  subcategoria: string
): Promise<ResultadoCorrecaoPatrimonialComAprendizado> {
  return db.transaction().execute(async (trx) => {
    // Validação ANTES de qualquer escrita — nunca corrige a ocorrência para depois descobrir que a
    // regra aprendida correspondente seria inválida (nunca cria categoria nova silenciosamente).
    await validarCategoriaNaTaxonomia(trx, categoria, subcategoria)

    const observado = await obterChaveObservadaPosicao(trx, entidadeDefinitivaId)
    if (observado === null) {
      return { sucesso: false as const, motivo: 'nao_e_posicao' as const }
    }

    const acoes: AcoesCorrecaoClassificacao = {
      categoria: { acao: 'definir', valor: categoria },
      subcategoria: { acao: 'definir', valor: subcategoria }
    }
    // Sem `opcoesOrigem`: grava sempre `origem: 'manual'` com proveniência `manual_ocorrencia`
    // (colunas regra_aprendida_patrimonial_* nulas) — mesmo comportamento padrão de sempre.
    const resultadoClassificacao = await aplicarCorrecaoClassificacaoNaTransacao(trx, entidadeDefinitivaId, versaoEsperada, acoes)
    if (!resultadoClassificacao.sucesso) {
      return { sucesso: false as const, motivo: 'conflito_versao' as const }
    }

    if (observado.chave.trim() === '') {
      return {
        sucesso: true as const,
        classificacao: { versao: resultadoClassificacao.versao, alterado: resultadoClassificacao.alterado },
        regraAprendida: null
      }
    }

    const identidade = identificarAtivo(observado.chave, observado.origemTipo)
    const regraAtual = await obterRegraAprendida(trx, identidade)
    const versaoEsperadaRegra = regraAtual?.versao ?? 0

    const resultadoRegra = await aplicarEscritaRegraAprendidaNaTransacao(
      trx,
      identidade,
      versaoEsperadaRegra,
      () => ({ categoria, subcategoria, estado: 'ativa' }),
      entidadeDefinitivaId
    )
    if (!resultadoRegra.sucesso) {
      // versaoEsperadaRegra foi lida dentro desta MESMA transação — nenhuma escrita concorrente de
      // outro processo pode ter mudado a versão entre a leitura e a escrita (conexão única,
      // transação já aberta). Um conflito aqui indicaria um bug de composição, nunca concorrência
      // real — falha alto e reverte a transação inteira, nunca aplica estado parcial.
      throw new AprendizadoClassificacaoPatrimonialError(`falha inesperada ao gravar regra aprendida: ${resultadoRegra.motivo}`)
    }

    return {
      sucesso: true as const,
      classificacao: { versao: resultadoClassificacao.versao, alterado: resultadoClassificacao.alterado },
      regraAprendida: { regraId: resultadoRegra.regraId, versao: resultadoRegra.versao, alterado: resultadoRegra.alterado }
    }
  })
}
