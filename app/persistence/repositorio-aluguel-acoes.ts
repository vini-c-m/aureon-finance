import type { Kysely } from 'kysely'
import type { Database } from './schema.js'
import { lerPayloadValidado, VALIDADORES_REGISTRO } from './validadores-payload.js'
import { assegurarLeituraPermitida, contasBtgSuspensas, leituraBtg, type LeituraBtg } from './repositorio-identidade-conta.js'
import { versaoAtual } from './versoes-processamento.js'
import type { ComponenteAluguelAcoes, LinhaAluguelParaAgregacao } from '../domain/aluguel-acoes.js'
import { paraDinheiro } from '../domain/dinheiro.js'

/**
 * Aluguel Ações — leitura vigente (Pacote 4 ETAPA 3, D6/D7). Mesma regra de vigência de
 * `listarRendasRecebidasVigentes`: só documentos `vigente` e, por documento, só a versão mais recente
 * da capacidade `renda-recebida` que existir. Nenhuma deduplicação — cada linha é um fato distinto.
 */
export async function listarAluguelAcoesVigentes(db: Kysely<Database>): Promise<LeituraBtg<LinhaAluguelParaAgregacao>> {
  await assegurarLeituraPermitida(db)
  const suspensas = await contasBtgSuspensas(db)
  const versaoCorrente = versaoAtual('btg', 'renda-recebida')
  const linhas = await db
    .selectFrom('registro_extraido as re')
    .innerJoin('documento_processamento as dp', 'dp.id', 're.processamento_id')
    .where('dp.excluido_em', 'is', null)
    .innerJoin('extrato_conta_escopo as es', 'es.documento_fisico_id', 'dp.documento_fisico_id')
    .select([
      'es.conta_id as conta_id', 'dp.documento_fisico_id as documentoFisicoId',
      'dp.processamento_versao as versao',
      're.provenancia_json as provenancia',
      're.payload_json as payload'
    ])
    .where('re.tipo', '=', 'btg-aluguel-acoes-conta-corrente')
    .where('dp.formato', '=', 'btg')
    .where('dp.capacidade', '=', 'renda-recebida')
    .where('es.estado', '=', 'vigente')
    .where('dp.processamento_versao', '=', (eb) =>
      eb
        .selectFrom('documento_processamento as d2')
        .select((e) => e.fn.max('d2.processamento_versao').as('maxima'))
        .whereRef('d2.documento_fisico_id', '=', 'dp.documento_fisico_id')
        .where('d2.formato', '=', 'btg')
        .where('d2.capacidade', '=', 'renda-recebida')
    )
    .orderBy('es.periodo_inicio')
    .orderBy('dp.documento_fisico_id')
    .execute()

  const resultado: LinhaAluguelParaAgregacao[] = []
  for (const linha of linhas) {
    if (suspensas.has(linha.conta_id)) continue
    const p = lerPayloadValidado<{ descricaoOriginal: string; componente: ComponenteAluguelAcoes; dataCredito: string; valor: number; ticker: string | null }>(
      linha.payload,
      'btg-aluguel-acoes-conta-corrente',
      VALIDADORES_REGISTRO
    )
    const provenancia = JSON.parse(linha.provenancia) as { aba: string; linha: number }
    resultado.push({
      documentoFisicoId: linha.documentoFisicoId,
      linha: provenancia.linha,
      data: p.dataCredito,
      componente: p.componente,
      valorCentavos: paraDinheiro(p.valor).centavos,
      ticker: p.ticker,
      descricaoOriginal: p.descricaoOriginal,
      processamentoDesatualizado: linha.versao < versaoCorrente
    })
  }
  return leituraBtg(resultado, suspensas)
}
