import type { Kysely } from 'kysely'
import type { Database } from '../persistence/schema.js'
import {
  aceitarCartoesPorOrdemDeLeitura,
  carregarRevisao,
  decidirLinhaSantander,
  incorporarRevisaoSantander,
  listarRevisoesSantanderPendentes,
  validarDecidirLinhaSantanderInput,
  type RevisaoSantanderCarregada
} from '../persistence/repositorio-revisao-santander.js'
import { exigeDecisaoDeCartao, exigeDecisaoDeValor, aguardaDecisao, propostaDeFechamentoPorImagem } from '../domain/revisao-fatura-santander.js'
import { promoverItensElegiveis } from './promover-pendentes.js'
import type {
  PendenciasRevisaoSantanderIpc,
  ResultadoIncorporacaoSantanderIpc,
  RevisaoSantanderIpc
} from './ipc-contract.js'

/**
 * Camada de aplicação da revisão humana de fatura Santander: monta o que a tela precisa e valida o que ela envia. As regras (o que exige
 * decisão, conferência, incorporação) vivem no domínio e na persistência; nada aqui decide valor financeiro. Erros de domínio viram recusa com
 * código curto — nunca stack nem conteúdo do documento.
 */

function paraIpc(r: RevisaoSantanderCarregada): RevisaoSantanderIpc {
  const { documento, decisoes, estado } = r
  const linhas = documento.linhas.map((l) => {
    const decisao = decisoes.get(l.registroId) ?? null
    const recorte = documento.recortes.get(l.registroId)
    return {
      registroId: l.registroId,
      ordem: l.ordem,
      pagina: l.pagina,
      situacao: l.leituraImagem?.situacao ?? null,
      motivo: l.leituraImagem?.motivo ?? null,
      exigeValor: exigeDecisaoDeValor(l),
      exigeCartao: exigeDecisaoDeCartao(l),
      aguardaDecisao: aguardaDecisao(l, decisao),
      descricao: l.descricaoOriginal,
      atual: { dataOriginal: l.dataOriginal, valorReais: l.valorReais, cartao: l.cartaoObservado },
      candidatos: {
        camada: l.leituraImagem?.camada ?? null,
        ocrColuna: l.leituraImagem?.ocrColuna ?? null,
        ocrLinha: l.leituraImagem?.ocrLinha ?? null
      },
      cartaoExtraido: l.cartaoObservado,
      cartaoSugerido: l.cartaoPorOrdemDeLeitura ?? null,
      recorteDataUrl: recorte ? `data:image/png;base64,${recorte}` : null,
      decisao: decisao ? { tipo: decisao.tipo, campos: decisao.campos, versao: decisao.versao } : null
    }
  })
  return {
    documentoFisicoId: documento.documentoFisicoId,
    nomeArquivo: documento.nomeArquivo,
    estado: r.estadoDocumento,
    pendentes: estado.pendentes,
    totalLinhas: documento.linhas.length,
    cartoes: r.cartoes,
    conferencia: estado.conferencia,
    podeIncorporar: r.estadoDocumento === 'pronto-para-incorporar',
    motivoNaoPode: estado.motivoNaoPode,
    cartoesAceitaveisEmLote: documento.linhas.filter((l) => exigeDecisaoDeCartao(l) && !exigeDecisaoDeValor(l) && !decisoes.has(l.registroId)).length,
    // Calculada sobre as linhas EXTRAÍDAS (imutáveis) e o resumo impresso, nunca sobre as decisões: continua estável enquanto a pessoa confirma linha a linha.
    propostaFechamento: r.estadoDocumento === 'incorporado' || r.estadoDocumento === 'equivalente-existente' ? { tipo: 'nenhuma' } : propostaDeFechamentoPorImagem(documento.linhas, documento.resumo),
    linhas
  }
}

export async function obterRevisaoSantanderIpc(db: Kysely<Database>, documentoFisicoId: string): Promise<RevisaoSantanderIpc | null> {
  if (!/^[a-f0-9]{64}$/.test(documentoFisicoId)) throw new Error('documento-invalido')
  const r = await carregarRevisao(db, documentoFisicoId)
  return r ? paraIpc(r) : null
}

export async function pendenciasRevisaoSantanderIpc(db: Kysely<Database>): Promise<PendenciasRevisaoSantanderIpc> {
  try {
    return { estado: 'ok', documentos: await listarRevisoesSantanderPendentes(db) }
  } catch (erro) {
    console.error('[aureon] falha ao listar revisões de fatura Santander pendentes:', erro instanceof Error ? erro.name : 'erro')
    return { estado: 'erro' }
  }
}

/** Cada linha decidida já virou item proposto; a promoção automática de sempre a leva aos totais. Falha de promoção não desfaz a decisão (os itens seguem elegíveis). */
async function promoverSemFalhar(db: Kysely<Database>): Promise<void> {
  try {
    await promoverItensElegiveis(db)
  } catch (erro) {
    console.error('[aureon] falha ao promover itens da revisão Santander automaticamente:', erro instanceof Error ? erro.name : 'erro')
  }
}

export async function decidirLinhaSantanderIpc(db: Kysely<Database>, bruto: unknown): Promise<RevisaoSantanderIpc | null> {
  const input = validarDecidirLinhaSantanderInput(bruto)
  const documentoFisicoId = await decidirLinhaSantander(db, input)
  await promoverSemFalhar(db)
  return obterRevisaoSantanderIpc(db, documentoFisicoId)
}

export async function aceitarCartoesSantanderIpc(db: Kysely<Database>, bruto: unknown): Promise<RevisaoSantanderIpc | null> {
  if (typeof bruto !== 'object' || bruto === null) throw new Error('payload-invalido')
  const { documentoFisicoId, chaveSolicitacao } = bruto as Record<string, unknown>
  if (typeof documentoFisicoId !== 'string' || !/^[a-f0-9]{64}$/.test(documentoFisicoId)) throw new Error('documento-invalido')
  if (typeof chaveSolicitacao !== 'string') throw new Error('chave-invalida')
  await aceitarCartoesPorOrdemDeLeitura(db, documentoFisicoId, chaveSolicitacao)
  await promoverSemFalhar(db)
  return obterRevisaoSantanderIpc(db, documentoFisicoId)
}

const RECUSAS_CONHECIDAS = new Set(['linhas-aguardam-decisao', 'linha-incompleta', 'reconciliacao-nao-comprovada', 'documento-nao-revisavel', 'conflito-com-fatura-incorporada', 'reapresentacao-sem-prova-documental'])

/**
 * Incorpora a revisão e roda a promoção automática de sempre (nenhuma regra nova: o item proposto segue o mesmo caminho de qualquer fatura). Uma
 * recusa de domínio vira `recusada` com código; falha de promoção NÃO desfaz a incorporação (os itens ficam elegíveis e a promoção roda de novo).
 */
export async function incorporarRevisaoSantanderIpc(db: Kysely<Database>, documentoFisicoId: unknown): Promise<ResultadoIncorporacaoSantanderIpc> {
  if (typeof documentoFisicoId !== 'string' || !/^[a-f0-9]{64}$/.test(documentoFisicoId)) return { resultado: 'recusada', motivo: 'documento-invalido' }
  try {
    const r = await incorporarRevisaoSantander(db, documentoFisicoId)
    try {
      await promoverItensElegiveis(db)
    } catch (erroPromocao) {
      console.error('[aureon] falha ao promover itens da revisão Santander automaticamente:', erroPromocao instanceof Error ? erroPromocao.name : 'erro')
    }
    return r
  } catch (erro) {
    const codigo = erro instanceof Error ? erro.message : 'falha'
    if (RECUSAS_CONHECIDAS.has(codigo)) return { resultado: 'recusada', motivo: codigo }
    console.error('[aureon] falha ao incorporar revisão Santander:', erro instanceof Error ? erro.name : 'erro')
    return { resultado: 'recusada', motivo: 'falha' }
  }
}
