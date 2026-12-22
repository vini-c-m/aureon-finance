import type { Kysely } from 'kysely'
import type { Database } from '../persistence/schema.js'
import { listarFaturasForaDosTotais } from '../persistence/repositorio-documentos.js'
import { obterCompetenciasDeclaradas } from '../persistence/repositorio-competencia.js'
import { listarPendenciasFaturaC6, listarProvisoriasFaturaC6 } from '../persistence/repositorio-decisao-fatura-c6.js'
import { formatarDinheiro } from '../domain/dinheiro.js'
import { periodoPorVencimentoDocumento } from '../domain/periodo.js'
import type { CartoesForaDosTotaisIpc, CartaoForaDosTotaisIpc } from './ipc-contract.js'

/**
 * Gastos de cartão que AINDA não estão nos totais mensais, e por quê (auditoria forense Pacote 3, F05). Nada aqui entra em Entradas/Saídas/Resultado nem decide
 * competência: só DECLARA, com valor, o que ficou de fora — para o usuário nunca ler "Saídas" do mês como se já incluíssem o cartão (ausência de informação ≠ zero).
 *
 * Valores: quando o próprio documento imprime o resumo (Santander) é o TOTAL IMPRESSO; senão, a soma das compras lidas. Fatura que o Aureon não conseguiu
 * conferir não tem o valor "adivinhado": mostra a contagem e `valor: null`.
 */

function dataBr(iso: string | null): string | null {
  const m = iso ? /^(\d{2})\/(\d{2})\/(\d{4})$/.exec(iso) : null
  return m ? `${m[1]}/${m[2]}/${m[3]}` : iso
}

async function santander(db: Kysely<Database>): Promise<CartaoForaDosTotaisIpc[]> {
  const registros = await db
    .selectFrom('registro_extraido as re')
    .innerJoin('documento_processamento as dp', 'dp.id', 're.processamento_id')
    .where('dp.excluido_em', 'is', null)
    .select(['dp.documento_fisico_id as documentoId', 'dp.id as processamentoId', 're.payload_json as payload'])
    .where('re.tipo', '=', 'santander-fatura-documento')
    .orderBy('dp.id')
    .execute()
  // só o processamento mais recente de cada documento
  const ultimo = new Map<string, { processamentoId: number; payload: string }>()
  for (const r of registros) ultimo.set(r.documentoId, { processamentoId: r.processamentoId, payload: r.payload })
  if (ultimo.size === 0) return []

  const retidas = await listarFaturasForaDosTotais(db)
  const declaradas = await obterCompetenciasDeclaradas(db, [...ultimo.keys()])
  const itens: CartaoForaDosTotaisIpc[] = []
  for (const [documentoId, { payload }] of ultimo) {
    const doc = JSON.parse(payload) as {
      vencimentoOriginal: string | null
      resumoDeclarado: { despesasBrasil: number; despesasExterior: number } | null
    }
    const retida = retidas.has(documentoId)
    if (!retida && declaradas.has(documentoId)) continue // já entra nos totais, no mês declarado
    if (!retida && periodoPorVencimentoDocumento(doc.vencimentoOriginal) !== null) continue // Já entra nos totais, no mês do vencimento impresso

    const compras = await db
      .selectFrom('entidade_definitiva as ed')
      .innerJoin('item_proposto as ip', 'ip.id', 'ed.item_proposto_id')
      .innerJoin('registro_extraido as re', 're.id', 'ip.registro_extraido_id')
      .innerJoin('documento_processamento as dp', 'dp.id', 're.processamento_id')
      .where('dp.excluido_em', 'is', null)
      .select((eb) => [eb.fn.countAll<number>().as('n'), eb.fn.sum<number>('ed.valor_principal_centavos').as('soma')])
      .where('dp.documento_fisico_id', '=', documentoId)
      .where('ed.excluida_em', 'is', null)
      .where('ip.tipo', '=', 'lancamento-fatura-santander')
      .where('ed.valor_principal_centavos', '>', 0)
      .executeTakeFirst()
    const venc = dataBr(doc.vencimentoOriginal)
    const rotulo = `Fatura Santander${venc ? ` · vencimento ${venc}` : ''}`
    const totalImpresso = doc.resumoDeclarado ? Math.round((doc.resumoDeclarado.despesasBrasil + doc.resumoDeclarado.despesasExterior) * 100) : null
    if (retida) {
      itens.push({ instituicao: 'Santander', motivo: 'retida-aguardando-revisao', rotulo, quantidade: 0, valor: totalImpresso === null ? null : formatarDinheiro({ centavos: totalImpresso }), valorTipo: totalImpresso === null ? 'nao-lido' : 'total-impresso' })
    } else {
      itens.push({ instituicao: 'Santander', motivo: 'competencia-nao-declarada', rotulo, quantidade: Number(compras?.n ?? 0), valor: formatarDinheiro({ centavos: Number(compras?.soma ?? 0) }), valorTipo: 'compras-lidas' })
    }
  }
  return itens
}

async function c6(db: Kysely<Database>): Promise<CartaoForaDosTotaisIpc[]> {
  // A versão provisória de uma fatura repetida já está nos totais: nunca é anunciada como valor de fora.
  const provisorias = await listarProvisoriasFaturaC6(db)
  const pendentes = (await listarPendenciasFaturaC6(db)).filter((id) => !provisorias.has(id))
  if (pendentes.length === 0) return []
  const registros = await db
    .selectFrom('registro_extraido as re')
    .innerJoin('documento_processamento as dp', 'dp.id', 're.processamento_id')
    .where('dp.excluido_em', 'is', null)
    .select(['dp.documento_fisico_id as documentoId', 're.payload_json as payload'])
    .where('dp.documento_fisico_id', 'in', pendentes)
    .where('re.tipo', '=', 'c6-fatura')
    .execute()
  const por = new Map<string, { n: number; compras: number }>()
  for (const r of registros) {
    const v = Math.round(Number((JSON.parse(r.payload) as { valorReais?: unknown }).valorReais ?? 0) * 100)
    const a = por.get(r.documentoId) ?? { n: 0, compras: 0 }
    if (v > 0) {
      a.n += 1
      a.compras += v
    }
    por.set(r.documentoId, a)
  }
  const nomes = await db.selectFrom('documento_fisico').select(['id', 'criado_em']).where('id', 'in', pendentes).orderBy('criado_em').execute()
  return nomes.map((d, i) => {
    const a = por.get(d.id) ?? { n: 0, compras: 0 }
    return { instituicao: 'C6' as const, motivo: 'competencia-c6-nao-declarada' as const, rotulo: `Fatura C6 · ${pendentes.length > 1 ? `documento ${i + 1} de ${pendentes.length}` : 'documento importado'}`, quantidade: a.n, valor: formatarDinheiro({ centavos: a.compras }), valorTipo: 'compras-lidas' as const }
  })
}

async function itauOcr(db: Kysely<Database>): Promise<CartaoForaDosTotaisIpc[]> {
  const docs = await db
    .selectFrom('ocr_documento')
    .select(['vencimento', 'total_impresso_centavos', 'lancamentos_atuais'])
    .where('estado', 'in', ['aguardando-revisao', 'parcialmente-revisado', 'revisado', 'promovido-parcialmente'])
    .orderBy('vencimento')
    .execute()
  return docs.map((d) => {
    const m = d.vencimento ? /^(\d{4})-(\d{2})-(\d{2})$/.exec(d.vencimento) : null
    return {
      instituicao: 'Itaú' as const,
      motivo: 'ocr-aguardando-revisao' as const,
      rotulo: `Fatura Itaú (imagem)${m ? ` · vencimento ${m[3]}/${m[2]}/${m[1]}` : ''}`,
      quantidade: d.lancamentos_atuais,
      valor: d.total_impresso_centavos === null ? null : formatarDinheiro({ centavos: d.total_impresso_centavos }),
      valorTipo: d.total_impresso_centavos === null ? ('nao-lido' as const) : ('total-impresso' as const)
    }
  })
}

export async function obterCartoesForaDosTotais(db: Kysely<Database>): Promise<CartoesForaDosTotaisIpc> {
  const itens = [...(await santander(db)), ...(await c6(db)), ...(await itauOcr(db))]
  return { itens }
}
