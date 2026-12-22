import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { existsSync, mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { openDatabase, closeDatabase, type OpenedDatabase } from '../../app/persistence/database.js'
import { criarProcessadorComPromocaoAutomatica } from '../../app/application/processar-documento-completo.js'
import { garantirTaxonomiaPadrao } from '../../app/application/taxonomia-padrao.js'
import { corrigirClassificacaoIpc, obterClassificacaoIpc } from '../../app/application/classificacao.js'
import { obterResumoHome } from '../../app/application/home.js'
import { executarReavaliacaoClassificacoes } from '../../app/application/reavaliar-classificacoes.js'
import {
  alterarRegra,
  aplicarRegrasDeCartaoAoHistorico,
  detectarPossiveisDuplicidadesDeAporte,
  garantirRegrasDeCartaoDoPacote,
  obterAtribuicaoEconomicaDaTransacao
} from '../../app/application/regras-cartao.js'
import { historicoRegraCartao, listarRegrasCartao, registrarSeAusente, RegraCartaoError } from '../../app/persistence/repositorio-regra-cartao.js'
import type { DecisaoDeCartao } from '../../app/domain/regra-cartao.js'
import { REGRAS_CARTAO_SINTETICAS as DECISAO_CARTOES_MASTER } from '../helpers/regras-cartao-sinteticas.js'
import { retratoDasTabelas } from './cartao-legado'
import { CARTAO_A, CARTAO_B, construirFaturaSantanderRevisao } from '../unit/ingestion/santander-fatura/fatura-sintetica-revisao'

/**
 * Regras de cartão da Master (decisão do usuário) em banco descartável e fatura sintética: cartão A = consumo (como 6101/6102/6103), cartão B = aporte em Cotas
 * Gouveias (como 6161). Prova a atribuição estrutural, a classificação automática na promoção, a aplicação ao histórico com prévia, a preservação de decisão manual,
 * a idempotência, a rastreabilidade/alteração da regra e que nada vira patrimônio, posição ou duplicidade.
 */
let dir: string
const abertos: OpenedDatabase[] = []
beforeEach(() => { dir = mkdtempSync(path.join(tmpdir(), 'aureon-regras-cartao-')) })
afterEach(async () => {
  for (const o of abertos.splice(0)) await closeDatabase(o)
  try { if (existsSync(dir)) rmSync(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 }) } catch { /* handle do SQLite no Windows */ }
})

const F = { valorLojaDois: '250,00' } as const
const A = '1111'
const B = '2222'
const decisao = (cartao: string, extra: Partial<DecisaoDeCartao> = {}): DecisaoDeCartao => ({ cartao, tratamento: 'consumo', atribuicaoEconomica: 'titular-principal', portadorDistinto: false, observacao: 'teste', ...extra })
const conta = (o: OpenedDatabase, t: string) => o.sqlite.prepare(`SELECT COUNT(*) n FROM ${t}`).pluck().get() as number

async function banco(nome = 'a', comRegras = false): Promise<OpenedDatabase> {
  const o = openDatabase(path.join(dir, `${nome}.db`))
  abertos.push(o)
  await garantirTaxonomiaPadrao(o.db)
  if (comRegras) await registrarRegrasDeTeste(o)
  return o
}
async function registrarRegrasDeTeste(o: OpenedDatabase, portadorDistintoB = false) {
  await registrarSeAusente(o.db, decisao(A))
  await registrarSeAusente(o.db, decisao(B, { tratamento: 'aporte-cotas-gouveias', portadorDistinto: portadorDistintoB }))
}
const proc = (o: OpenedDatabase) => criarProcessadorComPromocaoAutomatica(o.db, { chaveIdentidadeConta: new Uint8Array(32).fill(7) })
async function importar(o: OpenedDatabase, opcoes: Parameters<typeof construirFaturaSantanderRevisao>[0] = F, nome = 'f.pdf') {
  const r = await proc(o)(construirFaturaSantanderRevisao(opcoes), nome)
  if (!r.reconhecido || r.modelo !== 'fatura-santander') throw new Error('fatura sintética deveria ser reconhecida')
  return r
}
const idDe = (o: OpenedDatabase, descricao: string) => o.sqlite.prepare("SELECT id FROM entidade_definitiva WHERE json_extract(payload_json,'$.descricao') = ?").pluck().get(descricao) as number
const classif = (o: OpenedDatabase, id: number) => o.sqlite.prepare('SELECT categoria, subcategoria, tipo_economico t, origem, regra_padrao_chave p, regra_padrao_versao v FROM classificacao_financeira WHERE entidade_definitiva_id = ?').get(id) as { categoria: string | null; subcategoria: string | null; t: string | null; origem: string | null; p: string | null; v: number | null } | undefined
const ALVO = { categoria: 'Investimento', subcategoria: 'Cotas Gouveias', t: 'AporteInvestimento' }
const posicoes = (o: OpenedDatabase) => ({ posicoes: conta(o, 'entidade_definitiva') - (o.sqlite.prepare("SELECT COUNT(*) FROM entidade_definitiva WHERE tipo = 'transacao'").pluck().get() as number), carteiras: conta(o, 'carteira_usuario'), declaracoes: conta(o, 'ativo_declaracao_usuario'), vinculos: conta(o, 'titularidade_vinculo') })

describe('decisão do usuário registrada como regra explícita, rastreável e alterável', () => {
  it('entra uma vez, com histórico; reaplicar o registro não cria nada nem desfaz uma alteração posterior', async () => {
    const o = await banco()
    expect(await garantirRegrasDeCartaoDoPacote(o.db, DECISAO_CARTOES_MASTER, new Date('2026-10-22T10:00:00Z'))).toBe(5)
    expect(await garantirRegrasDeCartaoDoPacote(o.db, DECISAO_CARTOES_MASTER)).toBe(0)
    const regras = await listarRegrasCartao(o.db)
    expect(regras.map((r) => [r.cartao, r.tratamento, r.portadorDistinto, r.versao])).toEqual([
      ['6101', 'consumo', false, 1], ['6102', 'consumo', false, 1], ['6103', 'consumo', false, 1], ['6104', 'consumo', true, 1], ['6161', 'aporte-cotas-gouveias', false, 1]
    ])
    expect(DECISAO_CARTOES_MASTER).toHaveLength(5)
    expect(await historicoRegraCartao(o.db, '6161')).toMatchObject([{ evento: 'registrada', versao: 1, tratamentoAnterior: null, tratamentoNovo: 'aporte-cotas-gouveias' }])

    const alterada = await alterarRegra(o.db, { cartao: '6161', versaoEsperada: 1, tratamento: 'consumo', motivo: 'o usuário mudou de ideia' })
    expect(alterada.regra).toMatchObject({ versao: 2, tratamento: 'consumo' })
    await garantirRegrasDeCartaoDoPacote(o.db, DECISAO_CARTOES_MASTER) // reabrir o app não restaura a decisão original
    expect((await listarRegrasCartao(o.db)).find((r) => r.cartao === '6161')).toMatchObject({ versao: 2, tratamento: 'consumo' })
    expect(await historicoRegraCartao(o.db, '6161')).toMatchObject([{ evento: 'registrada', versao: 1 }, { evento: 'alterada', versao: 2, tratamentoAnterior: 'aporte-cotas-gouveias', tratamentoNovo: 'consumo', motivo: 'o usuário mudou de ideia' }])
  })

  it('alteração exige a versão atual e um motivo; sem mudança efetiva não grava versão', async () => {
    const o = await banco()
    await garantirRegrasDeCartaoDoPacote(o.db, DECISAO_CARTOES_MASTER)
    await expect(alterarRegra(o.db, { cartao: '6161', versaoEsperada: 7, tratamento: 'consumo', motivo: 'x motivo' })).rejects.toMatchObject({ codigo: 'conflito-de-versao' })
    await expect(alterarRegra(o.db, { cartao: '6161', versaoEsperada: 1, tratamento: 'consumo', motivo: '' })).rejects.toBeInstanceOf(RegraCartaoError)
    await expect(alterarRegra(o.db, { cartao: '0000', versaoEsperada: 1, tratamento: 'consumo', motivo: 'inexistente' })).rejects.toMatchObject({ codigo: 'nao-existe' })
    expect((await alterarRegra(o.db, { cartao: '6161', versaoEsperada: 1, tratamento: 'aporte-cotas-gouveias', motivo: 'mesma coisa' })).regra.versao).toBe(1)
    expect(await historicoRegraCartao(o.db, '6161')).toHaveLength(1)
  })
})

describe('faturas futuras: a regra classifica na promoção, sem confirmação', () => {
  it('compras do cartão de aporte viram Investimento / Cotas Gouveias + AporteInvestimento (origem regra, com proveniência); o cartão de consumo segue a natureza', async () => {
    const o = await banco('futura', true)
    await importar(o)
    for (const d of ['LOJA DOIS', 'LOJA TRES']) {
      expect(classif(o, idDe(o, d))).toMatchObject({ ...ALVO, origem: 'regra', p: 'cartao-santander:2222', v: 1 })
    }
    expect(classif(o, idDe(o, 'LOJA UM'))?.t ?? null).toBeNull() // consumo: nenhuma classificação imposta
    expect(classif(o, idDe(o, 'LOJA UM'))?.p ?? null).toBeNull()
    // O pagamento da fatura (crédito do documento) nunca virou entidade; nenhum posicionamento, carteira ou vínculo de patrimônio nasceu.
    expect(conta(o, 'entidade_definitiva')).toBe(3)
    expect(posicoes(o)).toEqual({ posicoes: 0, carteiras: 0, declaracoes: 0, vinculos: 0 })
    // As compras de aporte saem das saídas de consumo; só a LOJA UM (R$ 100,00) é despesa de consumo.
    const home = await obterResumoHome(o.db)
    expect(home.saidasValor).toBe('100.00')
    expect(home.distribuicaoOutrasMovimentacoes).toEqual([{ tipoEconomico: 'AporteInvestimento', quantidade: 2, valor: '280.00' }])
  })

  it('portador documental e atribuição econômica são coisas separadas e ambas ficam rastreáveis', async () => {
    const o = await banco('portador')
    await registrarSeAusente(o.db, decisao(A))
    await registrarSeAusente(o.db, decisao(B, { portadorDistinto: true })) // portador distinto, mas consumo do titular principal
    await importar(o)
    const tres = idDe(o, 'LOJA TRES')
    const atribuicao = await obterAtribuicaoEconomicaDaTransacao(o.db, tres)
    expect(atribuicao).toMatchObject({ cartao: B, portadorDocumental: 'PESSOA B', atribuicaoEconomica: 'titular-principal', tratamento: 'consumo', portadorDistinto: true, regraVersao: 1 })
    // A identificação documental do portador continua no lançamento, intacta; e consumo não impõe classificação alguma.
    expect(JSON.parse(o.sqlite.prepare('SELECT payload_json FROM entidade_definitiva WHERE id = ?').pluck().get(tres) as string)).toMatchObject({ titularObservado: 'PESSOA B', cartaoObservado: CARTAO_B })
    expect(classif(o, tres)?.t ?? null).toBeNull()
    expect(await obterAtribuicaoEconomicaDaTransacao(o.db, 999999)).toBeNull()
  })
})

describe('faturas já gravadas: aplicação ao histórico com prévia, sem perder decisão manual', () => {
  it('prévia não grava; aplicar leva só as compras do cartão de aporte; manual e aprendizado preservados; valores, documentos e patrimônio intactos; idempotente', async () => {
    const o = await banco('historico') // fatura importada ANTES da regra existir
    await importar(o)
    const dois = idDe(o, 'LOJA DOIS')
    const tres = idDe(o, 'LOJA TRES')
    // Decisão manual do usuário sobre a LOJA TRES (outra categoria): precisa sobreviver à regra.
    const cl = await obterClassificacaoIpc(o.db, tres)
    expect(await corrigirClassificacaoIpc(o.db, { entidadeDefinitivaId: tres, versaoEsperada: cl.versao, categoria: { acao: 'definir', valor: 'Alimentação' }, subcategoria: { acao: 'definir', valor: 'Restaurante' } } as never)).toMatchObject({ sucesso: true })
    await registrarRegrasDeTeste(o)

    const antes = retratoDasTabelas(o)
    const valores = o.sqlite.prepare('SELECT id, valor_principal_centavos, periodo_ano, periodo_mes, payload_json FROM entidade_definitiva ORDER BY id').all()
    const homeAntes = await obterResumoHome(o.db)
    expect(homeAntes.saidasValor).toBe('380.00')

    const previa = await aplicarRegrasDeCartaoAoHistorico(o.db)
    expect(previa).toMatchObject({ aplicada: false, comprasEmCartaoDeAporte: 2, reclassificadas: 1, manualPreservada: 1, manualDivergenteDoCartao: 1, deslocadoParaAporteCentavos: 25000 })
    expect(retratoDasTabelas(o)).toEqual(antes) // prévia: nada gravado

    const feito = await aplicarRegrasDeCartaoAoHistorico(o.db, { aplicar: true })
    expect(feito).toMatchObject({ aplicada: true, reclassificadas: 1, manualPreservada: 1 })
    expect(classif(o, dois)).toMatchObject({ ...ALVO, origem: 'regra', p: 'cartao-santander:2222' })
    expect(classif(o, tres)).toMatchObject({ categoria: 'Alimentação', subcategoria: 'Restaurante', origem: 'manual' }) // decisão manual intacta
    expect(o.sqlite.prepare('SELECT id, valor_principal_centavos, periodo_ano, periodo_mes, payload_json FROM entidade_definitiva ORDER BY id').all()).toEqual(valores) // valor, data, cartão: nada muda
    expect(conta(o, 'item_proposto')).toBe(3)
    expect(conta(o, 'entidade_definitiva')).toBe(3)
    expect(posicoes(o)).toEqual({ posicoes: 0, carteiras: 0, declaracoes: 0, vinculos: 0 })
    expect((await obterResumoHome(o.db)).saidasValor).toBe('130.00') // R$ 250,00 saiu do consumo (a LOJA TRES manual continua despesa)
    // O histórico de classificação registra a mudança (nada é sobrescrito sem rastro).
    expect(o.sqlite.prepare("SELECT COUNT(*) FROM classificacao_historico WHERE entidade_definitiva_id = ? AND campo = 'tipoEconomico'").pluck().get(dois)).toBeGreaterThan(0)

    const depois = retratoDasTabelas(o)
    const segunda = await aplicarRegrasDeCartaoAoHistorico(o.db, { aplicar: true })
    expect(segunda).toMatchObject({ reclassificadas: 0, semMudanca: 1, manualPreservada: 1 })
    expect(retratoDasTabelas(o)).toEqual(depois)
  })

  it('só COMPRA recebe o tratamento: encargo, tarifa e saque de um cartão de aporte preservam a natureza do documento', async () => {
    const o = await banco('natureza')
    await importar(o)
    await registrarRegrasDeTeste(o)
    const dois = idDe(o, 'LOJA DOIS')
    const tres = idDe(o, 'LOJA TRES')
    for (const [id, natureza] of [[dois, 'encargo'], [tres, 'tarifa']] as const) {
      o.sqlite.prepare("UPDATE item_proposto SET payload_json = json_set(payload_json, '$.natureza', ?) WHERE id = (SELECT item_proposto_id FROM entidade_definitiva WHERE id = ?)").run(natureza, id)
      o.sqlite.prepare("UPDATE entidade_definitiva SET payload_json = json_set(payload_json, '$.natureza', ?) WHERE id = ?").run(natureza, id)
    }
    expect(await aplicarRegrasDeCartaoAoHistorico(o.db, { aplicar: true })).toMatchObject({ comprasEmCartaoDeAporte: 0, reclassificadas: 0 })
    expect(classif(o, dois)?.t ?? null).toBeNull()
    expect(classif(o, tres)?.t ?? null).toBeNull()
  })

  it('mudar a regra de volta para consumo e reavaliar retira SÓ o que a regra pôs (origem regra); decisão manual segue', async () => {
    const o = await banco('volta', true)
    await importar(o)
    const dois = idDe(o, 'LOJA DOIS')
    const tres = idDe(o, 'LOJA TRES')
    const cl = await obterClassificacaoIpc(o.db, tres)
    await corrigirClassificacaoIpc(o.db, { entidadeDefinitivaId: tres, versaoEsperada: cl.versao, categoria: { acao: 'definir', valor: 'Alimentação' }, subcategoria: { acao: 'definir', valor: 'Restaurante' } } as never)
    expect(classif(o, dois)).toMatchObject(ALVO)
    const resultado = await alterarRegra(o.db, { cartao: B, versaoEsperada: 1, tratamento: 'consumo', motivo: 'cartão passa a ser consumo' })
    expect(resultado.comprasDoCartao).toBe(2)
    expect(classif(o, dois)).toMatchObject(ALVO) // a alteração sozinha não reclassifica nada: a reaplicação é explícita
    await executarReavaliacaoClassificacoes(o.db)
    expect(classif(o, dois)?.t ?? null).toBeNull()
    expect(classif(o, dois)?.p ?? null).toBeNull()
    expect(classif(o, tres)).toMatchObject({ categoria: 'Alimentação', origem: 'manual' })
  })
})

describe('dupla contagem de aporte com extrato bancário', () => {
  it('alerta (sem excluir nada) quando um aporte bancário no mesmo destino tem o mesmo valor, em competência igual ou vizinha, de uma compra de cartão de aporte', async () => {
    const o = await banco('duplicidade', true)
    await importar(o)
    expect(await detectarPossiveisDuplicidadesDeAporte(o.db)).toEqual([])
    // Cópia "bancária" do aporte da LOJA DOIS (mesmo valor, mesma competência, mesmo destino): origem lancamento-banco-a.
    const dois = idDe(o, 'LOJA DOIS')
    const itemOrigem = o.sqlite.prepare('SELECT ip.registro_extraido_id r FROM entidade_definitiva ed JOIN item_proposto ip ON ip.id = ed.item_proposto_id WHERE ed.id = ?').pluck().get(dois) as number
    const reg = o.sqlite.prepare('SELECT * FROM registro_extraido WHERE id = ?').get(itemOrigem) as Record<string, unknown>
    const novoReg = o.sqlite.prepare('INSERT INTO registro_extraido (processamento_id, tipo, ordem, provenancia_json, payload_json, criado_em) VALUES (?, ?, ?, ?, ?, ?)').run(reg['processamento_id'], 'banco-a-lancamento', 999, '{}', '{}', reg['criado_em']).lastInsertRowid
    const novoItem = o.sqlite.prepare('INSERT INTO item_proposto (registro_extraido_id, tipo, payload_json, criado_em) VALUES (?, ?, ?, ?)').run(novoReg, 'lancamento-banco-a', '{}', reg['criado_em']).lastInsertRowid
    const ed = o.sqlite.prepare('SELECT * FROM entidade_definitiva WHERE id = ?').get(dois) as Record<string, unknown>
    const novaEd = o.sqlite.prepare("INSERT INTO entidade_definitiva (item_proposto_id, tipo, valor_principal_centavos, payload_json, confirmado_em, periodo_ano, periodo_mes) VALUES (?, 'transacao', ?, '{}', ?, ?, ?)").run(novoItem, ed['valor_principal_centavos'], ed['confirmado_em'], ed['periodo_ano'], ed['periodo_mes']).lastInsertRowid
    o.sqlite.prepare("INSERT INTO classificacao_financeira (entidade_definitiva_id, tipo_economico, categoria, subcategoria, atualizado_em, origem) VALUES (?, 'AporteInvestimento', 'Investimento', 'Cotas Gouveias', ?, 'manual')").run(novaEd, ed['confirmado_em'])
    const achados = await detectarPossiveisDuplicidadesDeAporte(o.db)
    expect(achados).toEqual([{ compraDeCartaoId: dois, lancamentoBancarioId: Number(novaEd), valorCentavos: 25000 }])
    expect(conta(o, 'entidade_definitiva')).toBe(4) // só alerta: nada foi removido nem reclassificado
  })
})

describe('cartões sem regra', () => {
  it('sem nenhuma regra registrada o comportamento é exatamente o anterior (nada é presumido)', async () => {
    const o = await banco('sem-regra')
    await importar(o)
    expect((await aplicarRegrasDeCartaoAoHistorico(o.db, { aplicar: true }))).toMatchObject({ comprasEmCartaoDeAporte: 0, reclassificadas: 0 })
    expect(classif(o, idDe(o, 'LOJA TRES'))?.t ?? null).toBeNull()
    expect(CARTAO_A).toContain(A)
  })
})
