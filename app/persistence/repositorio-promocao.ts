import type { Kysely } from 'kysely'
import type { Database } from './schema.js'
import { paraDinheiro, precoUnitarioParaPayload, type Dinheiro } from '../domain/dinheiro.js'

/** `{ <campo>Centavos, <campo>Exato? }` — o campo exato só existe quando o centavo não é representável; nulo = sem preço. */
function preco(campo: string, v: number | null): Record<string, number | string | null> {
  if (v === null) return { [`${campo}Centavos`]: null }
  const p = precoUnitarioParaPayload(v)
  return p.exato === null ? { [`${campo}Centavos`]: p.centavos } : { [`${campo}Centavos`]: null, [`${campo}Exato`]: p.exato }
}
import { avaliarItem, type TipoDecisao } from '../domain/avaliacao-proposta.js'
import { resolverPeriodoEntidade } from '../domain/periodo.js'
import { lerPayloadValidado, VALIDADORES_PROPOSTA } from './validadores-payload.js'
import { buscarDecisoesResolvidasPorItem } from './repositorio-decisao.js'
import { obterPeriodoDeclaradoDoRegistro, obterPeriodoPorVencimentoDoRegistro } from './repositorio-competencia.js'

/**
 * Promoção Proposta → entidade definitiva. Reavalia sempre no
 * momento da confirmação (nunca confia em "pronta" calculado antes);
 * nunca muta `registro_extraido`/`item_proposto`; idempotente via
 * `UNIQUE(item_proposto_id)` em `entidade_definitiva` — confirmar de novo
 * o mesmo item reaproveita a linha existente, nunca duplica.
 */

const TIPO_ENTIDADE_POR_ITEM: Readonly<Record<string, string>> = {
  'lancamento-banco-a': 'transacao',
  'lancamento-c6': 'transacao',
  'lancamento-fatura-c6': 'transacao',
  'lancamento-fatura-itau': 'transacao',
  'lancamento-fatura-santander': 'transacao',
  'lancamento-santander': 'transacao',
  'lancamento-manual': 'transacao',
  'posicao-btg': 'posicao-observada',
  'posicao-btg-renda-fixa': 'posicao-observada',
  'posicao-btg-fundos': 'posicao-observada',
  'posicao-xp': 'posicao-observada',
  'posicao-ativos': 'posicao-observada',
  'receita-btg': 'receita-investimento',
  'operacao-finalizada': 'resultado-realizado'
}

interface ConversaoEntidade {
  tipo: string
  valorPrincipal: Dinheiro
  payload: unknown
}

/** Move cada campo monetário do payload de Proposta para centavos exatos; nunca deixa `number` fracionário no resultado. */
export function converterParaEntidade(tipoItem: string, payload: unknown): ConversaoEntidade {
  const tipoEntidade = TIPO_ENTIDADE_POR_ITEM[tipoItem]
  if (!tipoEntidade) {
    throw new Error(`item_proposto.tipo "${tipoItem}" não tem entidade definitiva correspondente`)
  }

  switch (tipoItem) {
    case 'lancamento-banco-a': {
      const p = payload as {
        data: string
        descricaoLancamento: string
        detalheLancamento: string | null
        identificadorDocumentoBanco: string | null
        valor: number
        direcaoDeclarada: string | null
      }
      return {
        tipo: tipoEntidade,
        valorPrincipal: paraDinheiro(p.valor),
        payload: {
          data: p.data,
          descricaoLancamento: p.descricaoLancamento,
          detalheLancamento: p.detalheLancamento,
          identificadorDocumentoBanco: p.identificadorDocumentoBanco,
          direcaoDeclarada: p.direcaoDeclarada
        }
      }
    }
    case 'lancamento-c6': {
      const p = payload as {
        dataPrincipal: string
        dataContabil: string
        titulo: string
        descricao: string | null
        valor: number
        direcao: string
      }
      return {
        tipo: tipoEntidade,
        valorPrincipal: paraDinheiro(p.valor),
        payload: { dataPrincipal: p.dataPrincipal, dataContabil: p.dataContabil, titulo: p.titulo, descricao: p.descricao, direcao: p.direcao }
      }
    }
    case 'lancamento-fatura-c6': {
      const p = payload as {
        data: string
        descricao: string
        categoriaEmissor: string | null
        parcela: unknown
        valorReais: number
        sinalValor: string
        internacional: boolean
        valorDolares: number
      }
      return {
        tipo: tipoEntidade,
        valorPrincipal: paraDinheiro(p.valorReais),
        payload: {
          data: p.data,
          descricao: p.descricao,
          categoriaEmissor: p.categoriaEmissor,
          parcela: p.parcela,
          sinalValor: p.sinalValor,
          internacional: p.internacional,
          valorDolares: p.valorDolares
        }
      }
    }
    case 'lancamento-fatura-itau': {
      const p = payload as { portadorObservado: string | null; data: string; descricao: string; valorReais: number; parcela: unknown }
      return {
        tipo: tipoEntidade,
        valorPrincipal: paraDinheiro(p.valorReais),
        payload: { portadorObservado: p.portadorObservado, data: p.data, descricao: p.descricao, parcela: p.parcela }
      }
    }
    case 'lancamento-fatura-santander': {
      const p = payload as {
        natureza: string
        titularObservado: string | null
        cartaoObservado: string | null
        produtoObservado: string | null
        dataOriginal: string
        descricao: string
        parcela: unknown
        valorReais: number
        valorDolares: number | null
        internacional: boolean
      }
      return {
        tipo: tipoEntidade,
        valorPrincipal: paraDinheiro(p.valorReais),
        payload: {
          natureza: p.natureza,
          titularObservado: p.titularObservado,
          cartaoObservado: p.cartaoObservado,
          produtoObservado: p.produtoObservado,
          dataOriginal: p.dataOriginal,
          descricao: p.descricao,
          parcela: p.parcela,
          valorDolares: p.valorDolares,
          internacional: p.internacional
        }
      }
    }
    case 'posicao-btg': {
      const p = payload as {
        classeAtivo?: string
        codigoAtivo: string
        nomeAtivo: string
        quantidade: number
        precoFechamento: number
        precoMedio: number | null
        saldoBruto: number
      }
      return {
        tipo: tipoEntidade,
        valorPrincipal: paraDinheiro(p.saldoBruto),
        payload: {
          classeAtivo: p.classeAtivo ?? 'Ações',
          codigoAtivo: p.codigoAtivo,
          nomeAtivo: p.nomeAtivo,
          quantidade: p.quantidade,
          ...preco('precoFechamento', p.precoFechamento),
          ...preco('precoMedio', p.precoMedio)
        }
      }
    }
    case 'posicao-btg-renda-fixa': {
      const p = payload as {
        classeAtivo: string
        nomeAtivo: string
        codigoAtivo: string
        dataEmissao: string
        dataVencimento: string
        liquidez: string
        diasCarenciaLiquidez: number | null
        dataInicialLiquidez: string | null
        taxa: string
        quantidade: number
        preco: number
        saldoBruto: number
      }
      return {
        tipo: tipoEntidade,
        valorPrincipal: paraDinheiro(p.saldoBruto),
        payload: {
          classeAtivo: p.classeAtivo,
          nomeAtivo: p.nomeAtivo,
          codigoAtivo: p.codigoAtivo,
          dataEmissao: p.dataEmissao,
          dataVencimento: p.dataVencimento,
          liquidez: p.liquidez,
          diasCarenciaLiquidez: p.diasCarenciaLiquidez,
          dataInicialLiquidez: p.dataInicialLiquidez,
          taxa: p.taxa,
          quantidade: p.quantidade,
          ...preco('preco', p.preco)
        }
      }
    }
    case 'posicao-btg-fundos': {
      const p = payload as {
        nomeAtivo: string
        dataReferencia: string
        saldoLiquidoAnterior: number | null
        quantidadeCotas: number
        cotacaoAtual: number
        saldoBruto: number
        provisaoIr: number | null
        provisaoIof: number | null
        saldoLiquido: number
        variacaoNominal: number
      }
      return {
        tipo: tipoEntidade,
        valorPrincipal: paraDinheiro(p.saldoBruto),
        payload: {
          nomeAtivo: p.nomeAtivo,
          dataReferencia: p.dataReferencia,
          saldoLiquidoAnteriorCentavos: p.saldoLiquidoAnterior === null ? null : paraDinheiro(p.saldoLiquidoAnterior).centavos,
          quantidadeCotas: p.quantidadeCotas,
          cotacaoAtual: p.cotacaoAtual,
          provisaoIrCentavos: p.provisaoIr === null ? null : paraDinheiro(p.provisaoIr).centavos,
          provisaoIofCentavos: p.provisaoIof === null ? null : paraDinheiro(p.provisaoIof).centavos,
          saldoLiquidoCentavos: paraDinheiro(p.saldoLiquido).centavos,
          variacaoNominalCentavos: paraDinheiro(p.variacaoNominal).centavos
        }
      }
    }
    case 'lancamento-manual': {
      const p = payload as { data: string; descricaoLancamento: string; complemento: string | null; valor: number; instituicao: string | null }
      return {
        tipo: tipoEntidade,
        valorPrincipal: paraDinheiro(p.valor),
        payload: { data: p.data, descricaoLancamento: p.descricaoLancamento, complemento: p.complemento, instituicao: p.instituicao ?? null, origem: 'manual' }
      }
    }
    case 'lancamento-santander': {
      const p = payload as { data: string; descricaoLancamento: string; complemento: string | null; valor: number }
      return {
        tipo: tipoEntidade,
        valorPrincipal: paraDinheiro(p.valor),
        payload: { data: p.data, descricaoLancamento: p.descricaoLancamento, complemento: p.complemento }
      }
    }
    case 'posicao-xp': {
      const p = payload as {
        dataPosicao: string
        numeroConta: string
        titularObservado: string
        classeAtivo: string
        nomeAtivo: string
        valorPosicao: number
        percentualAlocacao: number
        rentabilidadeLiquida: number | null
        rentabilidadeBruta: number | null
        valorAplicado: number | null
        valorLiquido: number | null
      }
      return {
        tipo: tipoEntidade,
        valorPrincipal: paraDinheiro(p.valorPosicao),
        payload: {
          dataPosicao: p.dataPosicao,
          numeroConta: p.numeroConta,
          titularObservado: p.titularObservado,
          classeAtivo: p.classeAtivo,
          nomeAtivo: p.nomeAtivo,
          percentualAlocacao: p.percentualAlocacao,
          rentabilidadeLiquida: p.rentabilidadeLiquida,
          rentabilidadeBruta: p.rentabilidadeBruta,
          valorAplicadoCentavos: p.valorAplicado === null ? null : paraDinheiro(p.valorAplicado).centavos,
          valorLiquidoCentavos: p.valorLiquido === null ? null : paraDinheiro(p.valorLiquido).centavos
        }
      }
    }
    case 'posicao-ativos': {
      const p = payload as {
        ativo: string
        quantidade: number | null
        precoMedio: number | null
        precoAquisicao: number | null
        operacao: string | null
        corretora: string | null
        opcao: string | null
        valorInvestido: number
        precoAtual: number | null
        valorAtual: number
        ganho: number
        percentualGanho: number
        setor: string
      }
      return {
        tipo: tipoEntidade,
        valorPrincipal: paraDinheiro(p.valorAtual),
        payload: {
          ativo: p.ativo,
          quantidade: p.quantidade,
          ...preco('precoMedio', p.precoMedio),
          ...preco('precoAquisicao', p.precoAquisicao),
          operacao: p.operacao,
          corretora: p.corretora,
          opcao: p.opcao,
          valorInvestidoCentavos: paraDinheiro(p.valorInvestido).centavos,
          ...preco('precoAtual', p.precoAtual),
          ganhoCentavos: paraDinheiro(p.ganho).centavos,
          percentualGanho: p.percentualGanho,
          setor: p.setor
        }
      }
    }
    case 'receita-btg': {
      const p = payload as { descricao: string; tipoProvento: string; dataLiquidacao: string | null; valor: number }
      return {
        tipo: tipoEntidade,
        valorPrincipal: paraDinheiro(p.valor),
        payload: { descricao: p.descricao, tipoProvento: p.tipoProvento, dataLiquidacao: p.dataLiquidacao }
      }
    }
    case 'operacao-finalizada': {
      const p = payload as {
        ativo: string
        operacao: string
        data: string
        tipo: string
        corretora: string
        precoMedio: number | null
        quantidade: number | null
        precoLiquidacao: number | null
        precoLiquidacaoTextoDeclarado: string | null
        totalLiquidacao: number
        resultado: number
        percentualResultado: number
      }
      // `valorPrincipal` é o Resultado (ganho/perda) — o conceito central desta capacidade, mesmo
      // papel de `saldoBruto` para Posição. `Preço Liquidação` NUNCA passa por `paraDinheiro`
      // (centavos): a coluna tem precisão decimal variável (achado real
      //) e `paraDinheiro` arredondaria silenciosamente para o centavo mais próximo — o
      // texto declarado (`precoLiquidacaoTextoDeclarado`) é a única fonte canônica preservada no
      // payload; o `number` (`precoLiquidacao`) é conveniência de leitura, nunca a base de cálculo
      // futuro.
      return {
        tipo: tipoEntidade,
        valorPrincipal: paraDinheiro(p.resultado),
        payload: {
          ativo: p.ativo,
          operacao: p.operacao,
          data: p.data,
          tipo: p.tipo,
          corretora: p.corretora,
          ...preco('precoMedio', p.precoMedio),
          quantidade: p.quantidade,
          precoLiquidacao: p.precoLiquidacao,
          precoLiquidacaoTextoDeclarado: p.precoLiquidacaoTextoDeclarado,
          totalLiquidacaoCentavos: paraDinheiro(p.totalLiquidacao).centavos,
          percentualResultado: p.percentualResultado
        }
      }
    }
    default:
      throw new Error(`item_proposto.tipo "${tipoItem}" não tem conversão definida`)
  }
}

function ehViolacaoUnique(error: unknown): boolean {
  if (!(error instanceof Error)) return false
  const codigo = (error as { code?: string }).code
  if (codigo === 'SQLITE_CONSTRAINT_UNIQUE' || codigo === 'SQLITE_CONSTRAINT_PRIMARYKEY') return true
  return error.message.includes('UNIQUE constraint failed')
}

export type MotivoConfirmacaoRecusada = 'item_nao_encontrado' | 'decisao_pendente' | 'a_receber' | 'valor_invalido'

/** IDs de item_proposto já promovidos a entidade definitiva — usado para excluí-los da avaliação (F2-C: item confirmado não é mais "proposta"). */
export async function buscarItensJaConfirmados(db: Kysely<Database>): Promise<Set<number>> {
  const linhas = await db.selectFrom('entidade_definitiva').select('item_proposto_id').execute()
  return new Set(linhas.map((l) => l.item_proposto_id))
}

export type ResultadoConfirmacao =
  | { confirmado: true; reaproveitado: boolean; tipo: string; entidadeId: number }
  | { confirmado: false; motivo: MotivoConfirmacaoRecusada }

/**
 * Confirma um item: reavalia (bloqueia se ainda necessitar decisão),
 * converte os campos monetários do payload para centavos exatos e
 * persiste a entidade definitiva. Nunca muta `item_proposto`/
 * `registro_extraido`. Idempotente: confirmar de novo o mesmo item
 * reaproveita a linha já existente.
 */
export async function confirmarItem(db: Kysely<Database>, itemPropostoId: number): Promise<ResultadoConfirmacao> {
  const linha = await db
    .selectFrom('item_proposto')
    .select(['id', 'tipo', 'payload_json'])
    .where('id', '=', itemPropostoId)
    .executeTakeFirst()
  if (!linha) {
    return { confirmado: false, motivo: 'item_nao_encontrado' }
  }

  const payloadValidado = lerPayloadValidado<unknown>(linha.payload_json, linha.tipo, VALIDADORES_PROPOSTA)
  const decisoesResolvidasPorItem = await buscarDecisoesResolvidasPorItem(db, [itemPropostoId])
  const avaliacao = avaliarItem({
    itemPropostoId,
    tipo: linha.tipo,
    payload: payloadValidado,
    decisoesResolvidas: (decisoesResolvidasPorItem.get(itemPropostoId) ?? []) as TipoDecisao[]
  })
  if (avaliacao.estado === 'a_receber') {
    return { confirmado: false, motivo: 'a_receber' }
  }
  if (avaliacao.estado !== 'pronta') {
    return { confirmado: false, motivo: 'decisao_pendente' }
  }

  let conversao: ConversaoEntidade
  try {
    conversao = converterParaEntidade(linha.tipo, payloadValidado)
  } catch {
    return { confirmado: false, motivo: 'valor_invalido' }
  }

  // Contexto de consulta (Fase 1 — "mês como contexto"), resolvido da evidência temporal da
  // Proposta (estágio 2), nunca de `confirmado_em`/data de importação. `null` quando o tipo não
  // tem evidência compatível — ausência preservada, nunca aproximada.
  //
  // Quando a evidência interna não resolve nada
  // (`posicao-btg`/`posicao-btg-renda-fixa`/`posicao-ativos`), consulta a competência DECLARADA
  // pelo usuário para o documento de origem — nunca o nome do arquivo, nunca a data de importação.
  // Ausência de declaração continua devolvendo `null` (mesmo comportamento de sempre — "Competência
  // não informada"), nunca aproximada por nenhum outro sinal.
  const periodo = resolverPeriodoEntidade(linha.tipo, payloadValidado as Record<string, unknown>) ?? (await obterPeriodoDeclaradoDoRegistro(db, itemPropostoId)) ?? (await obterPeriodoPorVencimentoDoRegistro(db, itemPropostoId))

  const agora = new Date().toISOString()
  try {
    const inserido = await db
      .insertInto('entidade_definitiva')
      .values({
        item_proposto_id: itemPropostoId,
        tipo: conversao.tipo,
        valor_principal_centavos: conversao.valorPrincipal.centavos,
        payload_json: JSON.stringify(conversao.payload),
        confirmado_em: agora,
        periodo_ano: periodo?.ano ?? null,
        periodo_mes: periodo?.mes ?? null
      })
      .returning('id')
      .executeTakeFirstOrThrow()
    return { confirmado: true, reaproveitado: false, tipo: conversao.tipo, entidadeId: inserido.id }
  } catch (error) {
    if (ehViolacaoUnique(error)) {
      const existente = await db
        .selectFrom('entidade_definitiva')
        .select(['id', 'tipo'])
        .where('item_proposto_id', '=', itemPropostoId)
        .executeTakeFirstOrThrow()
      return { confirmado: true, reaproveitado: true, tipo: existente.tipo, entidadeId: existente.id }
    }
    throw error
  }
}
