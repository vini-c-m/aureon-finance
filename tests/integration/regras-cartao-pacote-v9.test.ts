import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { openDatabase, closeDatabase, type OpenedDatabase } from '../../app/persistence/database.js'
import { criarProcessadorComPromocaoAutomatica } from '../../app/application/processar-documento-completo.js'
import { garantirTaxonomiaPadrao } from '../../app/application/taxonomia-padrao.js'
import { corrigirClassificacaoIpc, obterClassificacaoIpc } from '../../app/application/classificacao.js'
import { alterarRegra } from '../../app/application/regras-cartao.js'
import { listarRegrasCartao } from '../../app/persistence/repositorio-regra-cartao.js'
import { ConteudoBaseInvalidoError, montarBaseConhecimento, validarConteudoBase, type FontesBaseConhecimento } from '../../app/domain/base-conhecimento.js'
import type { DecisaoDeCartao } from '../../app/domain/regra-cartao.js'
import { abrirPacoteBase, gerarChaveCifraBase, gerarParAssinaturaBase, selarPacoteBase } from '../../app/secrets/pacote-base-conhecimento.js'
import { criarArmazemChaveBaseLocal } from '../../app/secrets/chave-base-local.js'
import type { ProtetorLocal } from '../../app/secrets/chaves-base-conhecimento-dev.js'
import { lerChavesPublicasConfiaveis, serializarChavesPublicas } from '../../app/secrets/chaves-publicas-base.js'
import { instalarBaseDisponivel, type DependenciasBase } from '../../app/application/base-conhecimento-servico.js'
import { derivarPacoteComRegrasCartao } from '../../app/application/gerar-base-conhecimento.js'
import { construirFaturaSantanderRevisao } from '../unit/ingestion/santander-fatura/fatura-sintetica-revisao'

/** A chave de conteúdo informada diretamente (como a embarcada no instalador entrega). Cópia: o serviço pode zerá-la. */
const copiaChave = (k: { id: string; chave: Uint8Array }) => ({ id: k.id, chave: Uint8Array.from(k.chave) })

/**
 * v9 — as decisões de cartão do usuário chegam SÓ pelo pacote protegido: nenhuma regra antes da ativação, registro idempotente depois da verificação criptográfica
 * aplicação ao histórico já importado sem tocar decisão manual, e derivação v8→v9 que preserva o conteúdo anterior. Tudo com chaves efêmeras e finais de cartão inventados.
 */
let dir: string
let pasta: string
const abertos: OpenedDatabase[] = []
const protetorFalso: ProtetorLocal = { proteger: (d) => Uint8Array.from(d, (b) => b ^ 0x5a), desproteger: (d) => Uint8Array.from(d, (b) => b ^ 0x5a) }
beforeEach(() => {
  dir = mkdtempSync(path.join(tmpdir(), 'aureon-v9-'))
  pasta = path.join(dir, 'pacotes')
})
afterEach(async () => {
  for (const o of abertos.splice(0)) await closeDatabase(o)
  try {
    if (existsSync(dir)) rmSync(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 })
  } catch {
    /* handle do SQLite no Windows */
  }
})

const A = '1111'
const B = '2222'
const REGRAS: DecisaoDeCartao[] = [
  { cartao: A, tratamento: 'consumo', atribuicaoEconomica: 'titular-principal', portadorDistinto: false, observacao: 'sintética' },
  { cartao: B, tratamento: 'aporte-cotas-gouveias', atribuicaoEconomica: 'titular-principal', portadorDistinto: false, observacao: 'sintética' }
]
const FONTES: FontesBaseConhecimento = {
  despesas: {
    planoDeContas: [
      { categoria: 'Casa', subcategoria: 'Manutenção' },
      { categoria: 'Fundos', subcategoria: 'Analisar' }
    ],
    tabRegras: [],
    historico: [0, 1].map((k) => ({ palavraChave: 'LOJA SINTETICA', categoria: 'Casa', subcategoria: 'Manutenção', sentido: null, ancora: `c-${k}` })),
    regrasComplementares: [],
    extensoesTaxonomia: [],
    mapeamentoCategoriaEmissor: []
  },
  patrimonio: { taxonomia: [{ categoria: 'Renda Variável', subcategoria: 'Ações' }], mapeamentoAtivos: [] }
}

const emissao = () => ({ chaveCifra: gerarChaveCifraBase(), par: gerarParAssinaturaBase() })
type Emissao = ReturnType<typeof emissao>

function pacote(e: Emissao, versao: number, regrasCartao?: DecisaoDeCartao[]): Uint8Array {
  const { conteudo } = montarBaseConhecimento(FONTES)
  const c = regrasCartao ? { ...conteudo, despesas: { ...conteudo.despesas, regrasCartao } } : conteudo
  return selarPacoteBase({ conteudo: c, versaoBase: versao, chaveCifra: e.chaveCifra, chaveAssinatura: e.par.privada })
}
function gravar(e: Emissao, versao: number, bytes: Uint8Array) {
  mkdirSync(pasta, { recursive: true })
  writeFileSync(path.join(pasta, `base-v${versao}.aureonpack`), bytes)
  writeFileSync(path.join(pasta, 'chaves-publicas.json'), serializarChavesPublicas([e.par.publica]))
}
const dependencias = (o: OpenedDatabase): DependenciasBase => ({
  db: o.db,
  diretoriosPacotes: [pasta],
  chavesPublicas: () => lerChavesPublicasConfiaveis([pasta]),
  armazemChave: criarArmazemChaveBaseLocal({ LOCALAPPDATA: path.join(dir, 'AppData') }, protetorFalso)
})

async function banco(): Promise<OpenedDatabase> {
  const o = openDatabase(path.join(dir, 'a.db'))
  abertos.push(o)
  await garantirTaxonomiaPadrao(o.db)
  return o
}
const proc = (o: OpenedDatabase) => criarProcessadorComPromocaoAutomatica(o.db, { chaveIdentidadeConta: new Uint8Array(32).fill(7) })
async function importar(o: OpenedDatabase) {
  const r = await proc(o)(construirFaturaSantanderRevisao({ valorLojaDois: '250,00' }), 'f.pdf')
  if (!r.reconhecido) throw new Error('fatura sintética deveria ser reconhecida')
}
const idDe = (o: OpenedDatabase, d: string) => o.sqlite.prepare("SELECT id FROM entidade_definitiva WHERE json_extract(payload_json,'$.descricao') = ?").pluck().get(d) as number
const classif = (o: OpenedDatabase, id: number) => o.sqlite.prepare('SELECT categoria, subcategoria, tipo_economico t, origem FROM classificacao_financeira WHERE entidade_definitiva_id = ?').get(id) as { categoria: string | null; subcategoria: string | null; t: string | null; origem: string | null }
const ALVO = { categoria: 'Investimento', subcategoria: 'Cotas Gouveias', t: 'AporteInvestimento' }
const nRegras = (o: OpenedDatabase) => o.sqlite.prepare('SELECT COUNT(*) FROM regra_cartao').pluck().get() as number
const retratoClassificacoes = (o: OpenedDatabase) => o.sqlite.prepare('SELECT entidade_definitiva_id, categoria, subcategoria, tipo_economico, origem FROM classificacao_financeira ORDER BY 1').all()

describe('banco limpo e v8: nenhuma regra de cartão', () => {
  it('banco novo e pacote sem regrasCartao (como o v8) não criam regra alguma', async () => {
    const o = await banco()
    expect(nRegras(o)).toBe(0)
    const e = emissao()
    gravar(e, 8, pacote(e, 8))
    const r = await instalarBaseDisponivel(dependencias(o), { chaveInformada: copiaChave(e.chaveCifra) })
    expect(r.resultado).toBe('instalada')
    expect(nRegras(o)).toBe(0)
  })

  it('pacote presente mas SEM ativação (código ausente): nada é registrado', async () => {
    const o = await banco()
    const e = emissao()
    gravar(e, 9, pacote(e, 9, REGRAS))
    expect((await instalarBaseDisponivel(dependencias(o))).resultado).toBe('sem-chave')
    expect(nRegras(o)).toBe(0)
  })

  it('pacote adulterado ou assinado por chave não confiável é recusado e não registra regra', async () => {
    const o = await banco()
    const e = emissao()
    const bytes = Uint8Array.from(pacote(e, 9, REGRAS))
    bytes[bytes.length - 5] = bytes[bytes.length - 5]! ^ 0xff
    gravar(e, 9, bytes)
    expect((await instalarBaseDisponivel(dependencias(o), { chaveInformada: copiaChave(e.chaveCifra) })).resultado).toBe('recusada')
    expect(nRegras(o)).toBe(0)

    const confiavel = emissao() // a chave pública confiável não é a de quem assinou
    gravar(confiavel, 9, pacote(e, 9, REGRAS))
    expect((await instalarBaseDisponivel(dependencias(o), { chaveInformada: copiaChave(e.chaveCifra) })).resultado).toBe('recusada')
    expect(nRegras(o)).toBe(0)
  })
})

describe('ativação do v9: regras + histórico', () => {
  it('registra as regras, leva as compras JÁ importadas do cartão de aporte ao tratamento decidido, preserva a decisão manual e é idempotente', async () => {
    const o = await banco()
    await importar(o) // histórico importado SEM regra
    const dois = idDe(o, 'LOJA DOIS')
    const tres = idDe(o, 'LOJA TRES')
    expect(classif(o, dois)).not.toMatchObject(ALVO)
    const cl = await obterClassificacaoIpc(o.db, tres)
    expect(await corrigirClassificacaoIpc(o.db, { entidadeDefinitivaId: tres, versaoEsperada: cl.versao, categoria: { acao: 'definir', valor: 'Alimentação' }, subcategoria: { acao: 'definir', valor: 'Restaurante' } } as never)).toMatchObject({ sucesso: true })

    const e = emissao()
    gravar(e, 9, pacote(e, 9, REGRAS))
    const r = await instalarBaseDisponivel(dependencias(o), { chaveInformada: copiaChave(e.chaveCifra) })
    expect(r.resultado).toBe('instalada')
    expect((await listarRegrasCartao(o.db)).map((x) => [x.cartao, x.tratamento, x.versao])).toEqual([
      [A, 'consumo', 1],
      [B, 'aporte-cotas-gouveias', 1]
    ])
    expect(classif(o, dois)).toMatchObject({ ...ALVO, origem: 'regra' })
    expect(classif(o, tres)).toMatchObject({ categoria: 'Alimentação', subcategoria: 'Restaurante', origem: 'manual' }) // manual vence a regra de cartão

    const retrato = retratoClassificacoes(o)
    expect((await instalarBaseDisponivel(dependencias(o))).resultado).toBe('atualizada') // segunda execução: nada novo
    expect(retratoClassificacoes(o)).toEqual(retrato)
    expect(nRegras(o)).toBe(2)
  })

  it('alteração posterior do usuário não é revertida por um pacote novo; a regra mudada vale para faturas futuras', async () => {
    const o = await banco()
    const e = emissao()
    gravar(e, 9, pacote(e, 9, REGRAS))
    await instalarBaseDisponivel(dependencias(o), { chaveInformada: copiaChave(e.chaveCifra) })
    await alterarRegra(o.db, { cartao: B, versaoEsperada: 1, tratamento: 'consumo', motivo: 'o usuário mudou de ideia' })
    gravar(e, 10, pacote(e, 10, REGRAS))
    expect((await instalarBaseDisponivel(dependencias(o))).resultado).toBe('instalada')
    expect((await listarRegrasCartao(o.db)).find((x) => x.cartao === B)).toMatchObject({ versao: 2, tratamento: 'consumo' })
    await importar(o)
    expect(classif(o, idDe(o, 'LOJA DOIS'))).not.toMatchObject(ALVO)
  })

  it('com a regra instalada ANTES da fatura, a compra do cartão de aporte já nasce no destino decidido', async () => {
    const o = await banco()
    const e = emissao()
    gravar(e, 9, pacote(e, 9, REGRAS))
    await instalarBaseDisponivel(dependencias(o), { chaveInformada: copiaChave(e.chaveCifra) })
    await importar(o)
    expect(classif(o, idDe(o, 'LOJA DOIS'))).toMatchObject({ ...ALVO, origem: 'regra' })
  })
})

describe('contrato do conteúdo e derivação v8→v9', () => {
  it('regra inválida (final com 3 dígitos, tratamento desconhecido, duplicada) impede selar/abrir o conteúdo', () => {
    const { conteudo } = montarBaseConhecimento(FONTES)
    const com = (r: unknown[]) => ({ ...conteudo, despesas: { ...conteudo.despesas, regrasCartao: r as DecisaoDeCartao[] } })
    expect(() => validarConteudoBase(com(REGRAS))).not.toThrow()
    expect(() => validarConteudoBase(com([{ ...REGRAS[0]!, cartao: '123' }]))).toThrow(ConteudoBaseInvalidoError)
    expect(() => validarConteudoBase(com([{ ...REGRAS[0]!, tratamento: 'qualquer' }]))).toThrow(ConteudoBaseInvalidoError)
    expect(() => validarConteudoBase(com([REGRAS[0], REGRAS[0]]))).toThrow(ConteudoBaseInvalidoError)
  })

  it('deriva v9 de um pacote verificado preservando o conteúdo; recusa versão não maior, origem com regras, regras inválidas e chave não confiável', () => {
    const e = emissao()
    const v8 = pacote(e, 8)
    const confiaveis = [e.par.publica]
    const base = { pacoteOrigem: v8, regrasCartao: REGRAS, versaoBase: 9, chaveCifra: e.chaveCifra, chaveAssinatura: e.par.privada, chavesPublicasConfiaveis: confiaveis }
    const { pacote: v9, cartoes } = derivarPacoteComRegrasCartao(base)
    expect(cartoes).toBe(2)
    const aberto8 = abrirPacoteBase(v8, { chavesPublicasConfiaveis: confiaveis, chaveCifra: e.chaveCifra })
    const aberto9 = abrirPacoteBase(new Uint8Array(v9), { chavesPublicasConfiaveis: confiaveis, chaveCifra: e.chaveCifra })
    expect(aberto9.cabecalho.versaoBase).toBe(9)
    const { regrasCartao, ...despesas9 } = aberto9.conteudo.despesas
    expect(regrasCartao).toEqual(REGRAS)
    expect({ ...aberto9.conteudo, despesas: despesas9 }).toEqual(aberto8.conteudo) // TUDO o mais, idêntico ao v8
    expect(() => derivarPacoteComRegrasCartao({ ...base, versaoBase: 8 })).toThrow('versao-nao-maior')
    expect(() => derivarPacoteComRegrasCartao({ ...base, pacoteOrigem: new Uint8Array(v9), versaoBase: 10 })).toThrow('origem-ja-tem-regras-cartao')
    expect(() => derivarPacoteComRegrasCartao({ ...base, regrasCartao: [{ ...REGRAS[0]!, cartao: 'x' }] })).toThrow('regras-cartao-invalidas')
    expect(() => derivarPacoteComRegrasCartao({ ...base, chavesPublicasConfiaveis: [emissao().par.publica] })).toThrow()
  })
})
