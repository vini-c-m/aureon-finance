import { mkdirSync, readFileSync, renameSync, statSync, writeFileSync } from 'node:fs'
import path from 'node:path'
import type { Kysely } from 'kysely'
import type { Database } from '../persistence/schema.js'
import { normalizarPalavraChave, type EntradaRegra, type EntradaTaxonomia } from '../domain/taxonomia.js'
import { importarTaxonomiaEmTransacao, listarTaxonomiaReferencia } from '../persistence/repositorio-taxonomia.js'
import { importarRegrasEmTransacao } from '../persistence/repositorio-regras.js'
import { importarMapeamentoEmissorEmTransacao } from '../persistence/repositorio-mapeamento-emissor.js'
import type { ComplementoReferenciaLocal } from './importar-referencia-despesas.js'
import type {
  EstadoReferenciaClassificacaoIpc,
  MotivoComplementoInvalidoIpc,
  MotivoEntradaIgnoradaIpc,
  ResumoComplementoClassificacaoIpc
} from './ipc-contract.js'

/**
 * Arquivo COMPLEMENTAR de regras de classificação, escolhido pela interface em vez de copiado à mão para uma pasta interna.
 *
 * É o mesmo conhecimento que `referencias-locais.json` já carregava (regras adicionais, extensões de taxonomia e mapeamento do emissor) e segue o
 * mesmo caminho: depois de validado, é guardado na pasta de dados do usuário e passa a ser aplicado também a cada planilha de referência importada
 * (`carregarComplementoReferencia`). Nunca entra no instalador. A validação rejeita o arquivo inteiro quando a estrutura/versão não é reconhecida e
 * IGNORA (contando e informando) entradas isoladas incompletas, repetidas ou perigosas por serem curtas demais — o conteúdo aceito vai pelo MESMO
 * reconciliador das regras da planilha (categoria fora do plano ou conflito → "necessita revisão", nunca aplicada).
 */

export const VERSAO_COMPLEMENTO_CLASSIFICACAO = 1
export const NOME_ARQUIVO_COMPLEMENTO = 'referencias-locais.json'
const TAMANHO_MAXIMO_BYTES = 2 * 1024 * 1024
const MAXIMO_ENTRADAS_POR_LISTA = 5000
/** Palavra-chave curta demais casaria com quase qualquer lançamento (falso positivo): não é aceita. */
const TAMANHO_MINIMO_PALAVRA_CHAVE = 3

export type ResultadoValidacaoComplemento =
  | { valido: true; complemento: ComplementoReferenciaLocal; resumo: ResumoComplementoClassificacaoIpc }
  | { valido: false; motivo: MotivoComplementoInvalidoIpc }

const ehTexto = (v: unknown): v is string => typeof v === 'string' && v.trim() !== ''

type Contagem = Map<MotivoEntradaIgnoradaIpc, number>
const contar = (c: Contagem, motivo: MotivoEntradaIgnoradaIpc) => c.set(motivo, (c.get(motivo) ?? 0) + 1)

function entradasDe(lista: unknown[], regra: boolean, ignoradas: Contagem): EntradaRegra[] {
  const vistas = new Set<string>()
  const saida: EntradaRegra[] = []
  for (const e of lista) {
    const o = typeof e === 'object' && e !== null ? (e as Record<string, unknown>) : null
    if (!o || !ehTexto(o['palavraChave']) || !ehTexto(o['categoria']) || !ehTexto(o['subcategoria'])) {
      contar(ignoradas, 'incompleta')
      continue
    }
    const palavraChave = (o['palavraChave'] as string).trim()
    if (regra && normalizarPalavraChave(palavraChave).length < TAMANHO_MINIMO_PALAVRA_CHAVE) {
      contar(ignoradas, 'palavra-curta')
      continue
    }
    const categoria = (o['categoria'] as string).trim()
    const subcategoria = (o['subcategoria'] as string).trim()
    const chave = `${normalizarPalavraChave(palavraChave)}\u0000${categoria}\u0000${subcategoria}`
    if (vistas.has(chave)) {
      contar(ignoradas, 'repetida')
      continue
    }
    vistas.add(chave)
    saida.push({ palavraChave, categoria, subcategoria })
  }
  return saida
}

function taxonomiaDe(lista: unknown[], ignoradas: Contagem): EntradaTaxonomia[] {
  const vistas = new Set<string>()
  const saida: EntradaTaxonomia[] = []
  for (const e of lista) {
    const o = typeof e === 'object' && e !== null ? (e as Record<string, unknown>) : null
    if (!o || !ehTexto(o['categoria']) || !ehTexto(o['subcategoria'])) {
      contar(ignoradas, 'incompleta')
      continue
    }
    const categoria = (o['categoria'] as string).trim()
    const subcategoria = (o['subcategoria'] as string).trim()
    const chave = `${categoria}\u0000${subcategoria}`
    if (vistas.has(chave)) {
      contar(ignoradas, 'repetida')
      continue
    }
    vistas.add(chave)
    saida.push({ categoria, subcategoria })
  }
  return saida
}

/** Valida o TEXTO do arquivo (sem tocar em disco nem banco). Pura. */
export function validarComplementoClassificacao(texto: string, tamanhoBytes: number = Buffer.byteLength(texto)): ResultadoValidacaoComplemento {
  if (tamanhoBytes > TAMANHO_MAXIMO_BYTES) return { valido: false, motivo: 'grande-demais' }
  let bruto: unknown
  try {
    bruto = JSON.parse(texto.replace(/^﻿/, ''))
  } catch {
    return { valido: false, motivo: 'nao-e-configuracao' }
  }
  if (typeof bruto !== 'object' || bruto === null || Array.isArray(bruto)) return { valido: false, motivo: 'nao-e-configuracao' }
  const o = bruto as Record<string, unknown>
  if (o['versao'] !== undefined && o['versao'] !== VERSAO_COMPLEMENTO_CLASSIFICACAO) return { valido: false, motivo: 'versao-nao-suportada' }

  const campos = ['regrasComplementares', 'extensoesTaxonomia', 'mapeamentoCategoriaEmissor'] as const
  const listas: Record<(typeof campos)[number], unknown[]> = { regrasComplementares: [], extensoesTaxonomia: [], mapeamentoCategoriaEmissor: [] }
  let algumCampo = false
  for (const campo of campos) {
    const v = o[campo]
    if (v === undefined) continue
    if (!Array.isArray(v)) return { valido: false, motivo: 'estrutura-invalida' }
    if (v.length > MAXIMO_ENTRADAS_POR_LISTA) return { valido: false, motivo: 'grande-demais' }
    listas[campo] = v
    algumCampo = true
  }
  if (!algumCampo) return { valido: false, motivo: 'nao-e-configuracao' }

  const ignoradas: Contagem = new Map()
  const complemento: ComplementoReferenciaLocal = {
    regras: entradasDe(listas.regrasComplementares, true, ignoradas),
    extensoesTaxonomia: taxonomiaDe(listas.extensoesTaxonomia, ignoradas),
    mapeamentoCategoriaEmissor: entradasDe(listas.mapeamentoCategoriaEmissor, false, ignoradas)
  }
  const aceitas = complemento.regras.length + complemento.extensoesTaxonomia.length + complemento.mapeamentoCategoriaEmissor.length
  if (aceitas === 0) return { valido: false, motivo: 'sem-conteudo' }
  const motivosIgnoradas = [...ignoradas.entries()].map(([motivo, quantidade]) => ({ motivo, quantidade }))
  return {
    valido: true,
    complemento,
    resumo: {
      regras: complemento.regras.length,
      extensoesTaxonomia: complemento.extensoesTaxonomia.length,
      mapeamentos: complemento.mapeamentoCategoriaEmissor.length,
      ignoradas: motivosIgnoradas.reduce((s, m) => s + m.quantidade, 0),
      motivosIgnoradas
    }
  }
}

/** Lê e valida o arquivo escolhido. Arquivo ausente/ilegível vira motivo, nunca exceção. */
export function lerComplementoClassificacaoDoArquivo(caminho: string): ResultadoValidacaoComplemento {
  try {
    const tamanho = statSync(caminho).size
    if (tamanho > TAMANHO_MAXIMO_BYTES) return { valido: false, motivo: 'grande-demais' }
    return validarComplementoClassificacao(readFileSync(caminho, 'utf8'), tamanho)
  } catch {
    return { valido: false, motivo: 'arquivo-ilegivel' }
  }
}

export interface ResultadoAplicacaoComplemento {
  regrasNovas: number
  regrasAtualizadas: number
  regrasJaExistentes: number
  regrasEmRevisao: number
  mapeamentosNovos: number
  categoriasNovas: number
}

/**
 * Aplica o complemento já validado numa ÚNICA transação (tudo ou nada: falha não deixa regra pela metade). Mesma ordem e mesmo reconciliador da
 * importação da planilha: extensões de taxonomia → regras → mapeamento do emissor. Idempotente.
 */
export async function aplicarComplementoClassificacao(db: Kysely<Database>, complemento: ComplementoReferenciaLocal): Promise<ResultadoAplicacaoComplemento> {
  return db.transaction().execute(async (trx) => {
    const taxonomia = await importarTaxonomiaEmTransacao(trx, complemento.extensoesTaxonomia)
    const regras = await importarRegrasEmTransacao(trx, complemento.regras)
    const mapeamento = await importarMapeamentoEmissorEmTransacao(trx, complemento.mapeamentoCategoriaEmissor, await listarTaxonomiaReferencia(trx))
    return {
      regrasNovas: regras.inseridas,
      regrasAtualizadas: regras.atualizadas,
      regrasJaExistentes: regras.semMudanca,
      regrasEmRevisao: regras.necessitamRevisao + mapeamento.necessitamRevisao,
      mapeamentosNovos: mapeamento.inseridas,
      categoriasNovas: taxonomia.inseridas
    }
  })
}

/** Guarda o complemento validado na pasta de dados do usuário (escrita atômica). Devolve false se não foi possível guardar. */
export function guardarComplementoLocal(userDataDir: string, complemento: ComplementoReferenciaLocal): boolean {
  try {
    mkdirSync(userDataDir, { recursive: true })
    const destino = path.join(userDataDir, NOME_ARQUIVO_COMPLEMENTO)
    const temporario = `${destino}.tmp`
    writeFileSync(
      temporario,
      JSON.stringify(
        { versao: VERSAO_COMPLEMENTO_CLASSIFICACAO, regrasComplementares: complemento.regras, extensoesTaxonomia: complemento.extensoesTaxonomia, mapeamentoCategoriaEmissor: complemento.mapeamentoCategoriaEmissor },
        null,
        2
      ),
      'utf8'
    )
    renameSync(temporario, destino)
    return true
  } catch {
    return false
  }
}

export async function estadoReferenciaClassificacao(db: Kysely<Database>, complementoGuardado: ComplementoReferenciaLocal | null, importacaoDisponivel = true): Promise<EstadoReferenciaClassificacaoIpc> {
  const linhas = await db.selectFrom('regra_categorizacao').select(['estado']).execute()
  const regrasAtivas = linhas.filter((l) => l.estado === 'ativa').length
  const guardado =
    complementoGuardado && complementoGuardado.regras.length + complementoGuardado.extensoesTaxonomia.length + complementoGuardado.mapeamentoCategoriaEmissor.length > 0
      ? { regras: complementoGuardado.regras.length, extensoesTaxonomia: complementoGuardado.extensoesTaxonomia.length, mapeamentos: complementoGuardado.mapeamentoCategoriaEmissor.length }
      : null
  return { importacaoDisponivel, regrasAtivas, regrasEmRevisao: linhas.length - regrasAtivas, complementoGuardado: importacaoDisponivel ? guardado : null }
}
