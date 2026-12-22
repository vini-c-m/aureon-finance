import { randomUUID } from 'node:crypto'
import type { Kysely } from 'kysely'
import type { Database } from '../persistence/schema.js'
import {
  chaveNomeCarteira,
  DadoCarteiraInvalidoError,
  normalizarChaveAtivo,
  normalizarNomeCarteira,
  parsePercentualParticipacao
} from '../domain/carteira-usuario.js'
import { CarteiraError, criarCarteira, declararAtivo, excluirCarteira, listarCarteiras, listarDeclaracoes, renomearCarteira } from '../persistence/repositorio-carteiras.js'
import type { DeclararAtivoIpcInput, ListagemCarteirasIpc, ResultadoCarteiraIpc } from './ipc-contract.js'

/**
 * Carteiras do usuário e declaração manual por ativo (itens 3 e 5) — fronteira de IPC. As mensagens vêm
 * prontas (o renderer não interpreta texto) e a participação sai como número declarado (%), sem cálculo. A carteira NÃO é Titular;
 * a participação NÃO altera valor, total nem composição.
 */
const MENSAGENS: Record<string, string> = {
  'ja-existe': 'Já existe uma carteira com esse nome.',
  'nao-existe': 'Essa carteira não existe mais.',
  'em-uso': 'Há ativos atribuídos a esta carteira. Mude a carteira desses ativos antes de excluí-la.',
  vazio: 'Preencha o campo.',
  longo: 'O texto é longo demais.',
  'caractere-invalido': 'O texto tem caracteres inválidos.',
  formato: 'Informe o percentual como número, de 0 a 100 (até 2 casas decimais).',
  faixa: 'O percentual deve estar entre 0 e 100.',
  erro: 'Não foi possível salvar. Nada foi alterado.'
}

const falha = (codigo: Extract<ResultadoCarteiraIpc, { ok: false }>['codigo'], detalhe: string = codigo): ResultadoCarteiraIpc => ({
  ok: false,
  codigo,
  mensagem: MENSAGENS[detalhe] ?? MENSAGENS['erro']!
})

function traduzir(e: unknown): ResultadoCarteiraIpc {
  if (e instanceof DadoCarteiraInvalidoError) return falha('invalido', e.motivo)
  if (e instanceof CarteiraError) return falha(e.codigo)
  console.error('[aureon] falha em ação de carteira.')
  return falha('erro')
}

const chaveCarteira = (v: unknown): string => {
  if (typeof v !== 'string' || v.length === 0 || v.length > 64) throw new CarteiraError('nao-existe')
  return v
}

export async function listarCarteirasIpc(db: Kysely<Database>): Promise<ListagemCarteirasIpc> {
  const [carteiras, declaracoes] = await Promise.all([listarCarteiras(db), listarDeclaracoes(db)])
  return {
    carteiras,
    declaracoes: declaracoes.map((d) => ({
      chaveAtivo: d.chaveAtivo,
      carteiraChave: d.carteiraChave,
      participacaoPercentual: d.participacaoPontosBase === null ? null : d.participacaoPontosBase / 100
    }))
  }
}

export async function criarCarteiraIpc(db: Kysely<Database>, input: { nome?: unknown }): Promise<ResultadoCarteiraIpc> {
  try {
    const nome = normalizarNomeCarteira(input?.nome)
    await criarCarteira(db, randomUUID(), nome, chaveNomeCarteira(nome), new Date().toISOString())
    return { ok: true }
  } catch (e) {
    return traduzir(e)
  }
}

export async function renomearCarteiraIpc(db: Kysely<Database>, input: { chave?: unknown; nome?: unknown }): Promise<ResultadoCarteiraIpc> {
  try {
    const nome = normalizarNomeCarteira(input?.nome)
    await renomearCarteira(db, chaveCarteira(input?.chave), nome, chaveNomeCarteira(nome), new Date().toISOString())
    return { ok: true }
  } catch (e) {
    return traduzir(e)
  }
}

export async function excluirCarteiraIpc(db: Kysely<Database>, input: { chave?: unknown }): Promise<ResultadoCarteiraIpc> {
  try {
    await excluirCarteira(db, chaveCarteira(input?.chave))
    return { ok: true }
  } catch (e) {
    return traduzir(e)
  }
}

/** `participacao` vazio/ausente = sem percentual declarado; `carteiraChave` `null` = sem carteira. */
export async function declararAtivoIpc(db: Kysely<Database>, input: DeclararAtivoIpcInput): Promise<ResultadoCarteiraIpc> {
  try {
    const chaveAtivo = normalizarChaveAtivo(input?.chaveAtivo)
    const carteira = input.carteiraChave === null || input.carteiraChave === undefined ? null : chaveCarteira(input.carteiraChave)
    const participacao =
      input.participacao === null || input.participacao === undefined || (typeof input.participacao === 'string' && input.participacao.trim() === '')
        ? null
        : parsePercentualParticipacao(input.participacao)
    await declararAtivo(db, chaveAtivo, carteira, participacao, new Date().toISOString())
    return { ok: true }
  } catch (e) {
    return traduzir(e)
  }
}
