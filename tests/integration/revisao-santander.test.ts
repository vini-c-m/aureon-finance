import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { existsSync, mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { openDatabase, closeDatabase, type OpenedDatabase } from '../../app/persistence/database.js'
import { criarProcessadorComPromocaoAutomatica } from '../../app/application/processar-documento-completo.js'
import { listarFaturasForaDosTotais } from '../../app/persistence/repositorio-documentos.js'
import { carregarRevisao } from '../../app/persistence/repositorio-revisao-santander.js'
import {
  aceitarCartoesSantanderIpc,
  decidirLinhaSantanderIpc,
  incorporarRevisaoSantanderIpc,
  obterRevisaoSantanderIpc,
  pendenciasRevisaoSantanderIpc
} from '../../app/application/revisao-santander-ipc.js'
import type { RevisaoSantanderIpc } from '../../app/application/ipc-contract.js'
import { CARTAO_A, CARTAO_B, construirFaturaSantanderRevisao } from '../unit/ingestion/santander-fatura/fatura-sintetica-revisao'

/**
 * Revisão humana de fatura Santander retida, em banco descartável e documento sintético: a decisão vive numa camada própria, a soma
 * fechar nunca incorpora uma linha, e a incorporação cria os itens propostos com o cartão decidido sem duplicar nada.
 */
let tempDir: string
let opened: OpenedDatabase
let caminho: string
beforeEach(() => {
  tempDir = mkdtempSync(path.join(tmpdir(), 'aureon-revisao-santander-'))
  caminho = path.join(tempDir, 'aureon.db')
  opened = openDatabase(caminho)
})
afterEach(async () => {
  await closeDatabase(opened)
  if (existsSync(tempDir)) rmSync(tempDir, { recursive: true, force: true, maxRetries: 20, retryDelay: 200 })
})

const conta = (tabela: string) => opened.sqlite.prepare(`SELECT COUNT(*) n FROM ${tabela}`).pluck().get() as number
let seq = 0
const chave = () => `chave-teste-${++seq}-${Math.random().toString(36).slice(2)}`

async function importar(opcoes: Parameters<typeof construirFaturaSantanderRevisao>[0] = { valorLojaDois: '25,00' }, nome = 'master-sintetica.pdf') {
  const processar = criarProcessadorComPromocaoAutomatica(opened.db)
  const resultado = await processar(construirFaturaSantanderRevisao(opcoes), nome)
  if (!resultado.reconhecido || resultado.modelo !== 'fatura-santander' || !resultado.documentoFisicoId) throw new Error('fatura sintética deveria ser reconhecida')
  return { resultado, documentoFisicoId: resultado.documentoFisicoId }
}

async function obter(documentoFisicoId: string): Promise<RevisaoSantanderIpc> {
  const r = await obterRevisaoSantanderIpc(opened.db, documentoFisicoId)
  if (!r) throw new Error('revisão deveria existir')
  return r
}

const linhaPorDescricao = (r: RevisaoSantanderIpc, descricao: string) => r.linhas.find((l) => l.descricao === descricao)!

describe('revisão assistida Santander — o que entra em revisão', () => {
  it('fatura que não fecha: entra só o que tem valor comprovado (cartão cujo VALOR TOTAL fechou); o resto espera decisão de VALOR — o cartão nunca bloqueia', async () => {
    const { resultado, documentoFisicoId } = await importar()
    expect(resultado.reconciliacao).toBe('divergente')
    expect(conta('item_proposto')).toBe(1) // LOJA UM: o VALOR TOTAL do cartão A fechou
    expect(conta('entidade_definitiva')).toBe(1)
    const revisao = await obter(documentoFisicoId)
    expect(revisao.estado).toBe('em-revisao')
    expect(revisao.cartoes).toEqual([CARTAO_A, CARTAO_B])
    expect(revisao.totalLinhas).toBe(4) // inclui o pagamento (evidência: nunca vira proposta)
    const tres = linhaPorDescricao(revisao, 'LOJA TRES')
    expect(tres.cartaoExtraido).toBe(CARTAO_B) // a ordem de leitura é a atribuição, sem prova de subtotal e sem bloquear
    expect(tres.cartaoSugerido).toBe(CARTAO_B)
    expect(tres.exigeCartao).toBe(false)
    expect(tres.exigeValor).toBe(true) // o VALOR TOTAL do cartão B não fechou e nada mais prova o valor
    expect(tres.aguardaDecisao).toBe(true)
    expect(linhaPorDescricao(revisao, 'LOJA UM').aguardaDecisao).toBe(false)
    expect(revisao.pendentes).toBe(2) // LOJA DOIS e LOJA TRES: valores sem prova (nenhum é de cartão)
    expect(revisao.conferencia.exata).toBe(false)
    expect(revisao.conferencia.despesas).toEqual({ declaradoCentavos: 38_000, lidoCentavos: 15_500 })
  })

  it('totais que fecham SEM subtotais impressos: os valores estão comprovados pelas somas, tudo entra, e o cartão da ordem de leitura leva só um AVISO informativo', async () => {
    const { resultado, documentoFisicoId } = await importar({ valorLojaDois: '250,00', semSubtotais: true }, 'sem-subtotais.pdf')
    expect(resultado.reconciliacao).toBe('exata') // valores fecham; a dúvida de cartão não é bloqueio
    expect(await obterRevisaoSantanderIpc(opened.db, documentoFisicoId)).toBeNull() // nada a revisar
    expect(conta('item_proposto')).toBe(3)
    expect(conta('entidade_definitiva')).toBe(3)
    const cartaoDaTres = (JSON.parse(opened.sqlite.prepare("SELECT payload_json FROM item_proposto WHERE payload_json LIKE '%LOJA TRES%'").pluck().get() as string) as { cartaoObservado: string }).cartaoObservado
    expect(cartaoDaTres).toBe(CARTAO_B)
    const registro = JSON.parse(opened.sqlite.prepare("SELECT payload_json FROM registro_extraido WHERE payload_json LIKE '%LOJA TRES%'").pluck().get() as string) as { cartaoNaoConferido?: boolean; cartaoPorColuna?: string }
    expect(registro).toMatchObject({ cartaoNaoConferido: true, cartaoPorColuna: CARTAO_A }) // aviso + coluna auditável
  })

  it('fatura que CONCILIA não entra em revisão (e não ganha sugestão de cartão); documento processado sem a evidência também não', async () => {
    const { documentoFisicoId: conciliada } = await importar({ valorLojaDois: '250,00' }, 'conciliada.pdf')
    expect(await obterRevisaoSantanderIpc(opened.db, conciliada)).toBeNull()
    expect(conta('item_proposto')).toBe(3)
    const sugestoes = opened.sqlite.prepare("SELECT COUNT(*) FROM registro_extraido WHERE tipo = 'santander-fatura-lancamento' AND payload_json LIKE '%cartaoPorOrdemDeLeitura%'").pluck().get()
    expect(sugestoes).toBe(0)

    const { documentoFisicoId: antiga } = await importar({ valorLojaDois: '25,00', bytesDiferentes: true }, 'antiga.pdf')
    // Documento "já importado antes desta versão": sem a sugestão no payload, permanece como estava (sem reprocessamento nem revisão).
    opened.sqlite.prepare("UPDATE registro_extraido SET payload_json = json_remove(json_remove(payload_json, '$.cartaoPorOrdemDeLeitura'), '$.titularPorOrdemDeLeitura') WHERE tipo = 'santander-fatura-lancamento'").run()
    expect(await obterRevisaoSantanderIpc(opened.db, antiga)).toBeNull()
  })
})

describe('revisão assistida Santander — a soma fechar NUNCA incorpora uma linha', () => {
  it('conferência exata com linha ainda aguardando decisão: a linha decidida entra sozinha; o documento só se conclui sem pendência', async () => {
    const { documentoFisicoId } = await importar()
    let revisao = await obter(documentoFisicoId)
    const dois = linhaPorDescricao(revisao, 'LOJA DOIS')
    revisao = (await decidirLinhaSantanderIpc(opened.db, { registroId: dois.registroId, tipo: 'confirmada', campos: { dataOriginal: null, descricao: null, valorReais: 250, cartao: null }, versaoEsperada: 0, chaveSolicitacao: chave() }))!
    // Com a correção, a soma lida fecha EXATAMENTE com o resumo impresso…
    expect(revisao.conferencia.exata).toBe(true)
    // …mas "LOJA TRES" ainda aguarda a decisão do valor (o VALOR TOTAL do cartão não fechou): nada pode ser incorporado.
    expect(revisao.pendentes).toBe(1)
    expect(revisao.podeIncorporar).toBe(false)
    expect(revisao.motivoNaoPode).toBe('linhas-aguardam-decisao')
    expect(await incorporarRevisaoSantanderIpc(opened.db, documentoFisicoId)).toEqual({ resultado: 'recusada', motivo: 'linhas-aguardam-decisao' })
    expect(conta('item_proposto')).toBe(2) // LOJA UM (valor comprovado) + a linha decidida (LOJA DOIS); a soma fechar nunca incorpora a que espera decisão
    expect(conta('santander_revisao_promocao')).toBe(0)
  })

  it('todas as linhas decididas mas a conferência NÃO fecha: a diferença é só informativa e não bloqueia a incorporação', async () => {
    const { documentoFisicoId } = await importar()
    let revisao = await obter(documentoFisicoId)
    for (const d of ['LOJA TRES', 'LOJA DOIS']) {
      revisao = (await decidirLinhaSantanderIpc(opened.db, { registroId: linhaPorDescricao(revisao, d).registroId, tipo: 'confirmada', campos: { dataOriginal: null, descricao: null, valorReais: null, cartao: null }, versaoEsperada: 0, chaveSolicitacao: chave() }))!
    }
    expect(revisao.pendentes).toBe(0)
    expect(revisao.conferencia.exata).toBe(false) // "LOJA DOIS" continua com o valor da camada de texto
    expect(revisao.estado).toBe('incorporado') // sem linha aguardando decisão a revisão se encerra sozinha
    expect(conta('item_proposto')).toBe(3) // LOJA UM (comprovada) + as duas decididas já viraram lançamento
    expect(await incorporarRevisaoSantanderIpc(opened.db, documentoFisicoId)).toMatchObject({ resultado: 'incorporada', itensCriados: 3 })
    expect(conta('item_proposto')).toBe(3)
    expect(conta('entidade_definitiva')).toBe(3) // LOJA DOIS entra com o valor lido (25,00): nenhum valor é inventado nem corrigido sem decisão
    expect((await listarFaturasForaDosTotais(opened.db)).has(documentoFisicoId)).toBe(false)
  })

  it('rejeitar uma linha a tira da conferência; rejeitar não é incorporar', async () => {
    const { documentoFisicoId } = await importar()
    const revisao = await obter(documentoFisicoId)
    let depois = revisao
    for (const d of ['LOJA TRES', 'LOJA DOIS']) {
      depois = (await decidirLinhaSantanderIpc(opened.db, { registroId: linhaPorDescricao(depois, d).registroId, tipo: 'rejeitada', campos: null, versaoEsperada: 0, chaveSolicitacao: chave() }))!
    }
    expect(depois.pendentes).toBe(0)
    expect(depois.conferencia.despesas.lidoCentavos).toBe(10_000) // só a LOJA UM
    expect(depois.estado).toBe('incorporado') // A conferência é informativa; sem pendência a revisão se encerra
    expect(conta('item_proposto')).toBe(1) // rejeitar não cria lançamento (só a LOJA UM, comprovada, entrou)
  })
})

describe('revisão assistida Santander — decisão, histórico e validação', () => {
  it('decisão idempotente pela chave, conflito de versão recusado, histórico preservado, cartão fora do documento recusado', async () => {
    const { documentoFisicoId } = await importar()
    const revisao = await obter(documentoFisicoId)
    const tres = linhaPorDescricao(revisao, 'LOJA TRES')
    const entrada = { registroId: tres.registroId, tipo: 'confirmada' as const, campos: { dataOriginal: null, descricao: null, valorReais: null, cartao: CARTAO_B }, versaoEsperada: 0, chaveSolicitacao: 'chave-fixa-0001' }
    await decidirLinhaSantanderIpc(opened.db, entrada)
    await decidirLinhaSantanderIpc(opened.db, entrada) // mesma chave: nada novo
    expect(conta('santander_revisao_decisao')).toBe(1)
    expect(conta('santander_revisao_decisao_historico')).toBe(1)
    await expect(decidirLinhaSantanderIpc(opened.db, { ...entrada, chaveSolicitacao: 'chave-fixa-0002' })).rejects.toThrow('conflito-versao')
    await expect(decidirLinhaSantanderIpc(opened.db, { ...entrada, versaoEsperada: 1, chaveSolicitacao: 'chave-fixa-0003', campos: { ...entrada.campos, cartao: '9999 XXXX XXXX 9999' } })).rejects.toThrow('cartao-invalido')
    await expect(decidirLinhaSantanderIpc(opened.db, { ...entrada, versaoEsperada: 1, chaveSolicitacao: 'chave-fixa-0004', campos: { ...entrada.campos, dataOriginal: '32/13' } })).rejects.toThrow('data-invalida')
    await expect(decidirLinhaSantanderIpc(opened.db, { ...entrada, versaoEsperada: 1, chaveSolicitacao: 'chave-fixa-0005', campos: { ...entrada.campos, valorReais: 0 } })).rejects.toThrow('valor-invalido')
    // A decisão confirmada já virou lançamento; trocá-la em silêncio reescreveria um fato — recusada, e o histórico continua intacto.
    await expect(decidirLinhaSantanderIpc(opened.db, { ...entrada, versaoEsperada: 1, chaveSolicitacao: 'chave-fixa-0006', campos: { ...entrada.campos, cartao: CARTAO_A } })).rejects.toThrow('linha-ja-incorporada')
    expect(conta('santander_revisao_decisao')).toBe(1)
    expect(conta('santander_revisao_decisao_historico')).toBe(1)
    // O registro extraído continua exatamente como foi extraído.
    const original = JSON.parse(opened.sqlite.prepare('SELECT payload_json FROM registro_extraido WHERE id = ?').pluck().get(tres.registroId) as string) as { cartaoObservado: string; cartaoPorOrdemDeLeitura: string }
    expect(original.cartaoObservado).toBe(CARTAO_B) // a ordem de leitura é a atribuição extraída; a decisão não reescreve o registro
    expect(original.cartaoPorOrdemDeLeitura).toBe(CARTAO_B)
  })

  it('aceitar em lote o cartão por ordem de leitura (documento retido por versão anterior, onde o cartão era dúvida): idempotente, com histórico por linha', async () => {
    const { documentoFisicoId } = await importar()
    // Emula o que a versão anterior gravava: cartão por coluna, nenhuma evidência de subtotal, e a linha ainda sem aviso.
    opened.sqlite.prepare("UPDATE registro_extraido SET payload_json = json_remove(json_set(payload_json, '$.cartaoObservado', ?), '$.subtotalDoCartao', '$.cartaoNaoConferido', '$.cartaoPorColuna', '$.titularPorColuna') WHERE tipo = 'santander-fatura-lancamento' AND payload_json LIKE '%LOJA TRES%'").run(CARTAO_A)
    opened.sqlite.prepare("UPDATE registro_extraido SET payload_json = json_remove(payload_json, '$.subtotalDoCartao') WHERE tipo = 'santander-fatura-lancamento'").run()
    const antes = await obter(documentoFisicoId)
    expect(antes.cartoesAceitaveisEmLote).toBe(1)
    const lote = chave()
    const depois = (await aceitarCartoesSantanderIpc(opened.db, { documentoFisicoId, chaveSolicitacao: lote }))!
    expect(depois.cartoesAceitaveisEmLote).toBe(0)
    expect(depois.pendentes).toBe(0)
    await aceitarCartoesSantanderIpc(opened.db, { documentoFisicoId, chaveSolicitacao: lote }) // repetir não duplica
    expect(conta('santander_revisao_decisao')).toBe(1)
    expect(conta('santander_revisao_decisao_historico')).toBe(1)
    expect(linhaPorDescricao(depois, 'LOJA TRES').decisao?.campos?.cartao).toBe(CARTAO_B)
  })
})

describe('revisão assistida Santander — incorporação, identidade e idempotência', () => {
  async function revisarTudo(documentoFisicoId: string) {
    const revisao = await obter(documentoFisicoId)
    const dois = linhaPorDescricao(revisao, 'LOJA DOIS')
    await decidirLinhaSantanderIpc(opened.db, { registroId: dois.registroId, tipo: 'confirmada', campos: { dataOriginal: null, descricao: null, valorReais: 250, cartao: null }, versaoEsperada: 0, chaveSolicitacao: chave() })
    const tres = linhaPorDescricao(revisao, 'LOJA TRES')
    await decidirLinhaSantanderIpc(opened.db, { registroId: tres.registroId, tipo: 'confirmada', campos: { dataOriginal: null, descricao: null, valorReais: null, cartao: null }, versaoEsperada: 0, chaveSolicitacao: chave() })
  }

  it('incorpora com o valor e o cartão DECIDIDOS, promove pelo caminho de sempre, e a segunda chamada não duplica', async () => {
    const { documentoFisicoId } = await importar()
    await revisarTudo(documentoFisicoId)
    const pronto = await obter(documentoFisicoId)
    expect(pronto.estado).toBe('incorporado') // sem pendência a revisão já se encerrou; incorporar de novo é idempotente
    expect(pronto.conferencia).toMatchObject({ exata: true, despesas: { declaradoCentavos: 38_000, lidoCentavos: 38_000 }, pagamentos: { declaradoCentavos: 10_000, lidoCentavos: 10_000 } })

    const resultado = await incorporarRevisaoSantanderIpc(opened.db, documentoFisicoId)
    expect(resultado).toMatchObject({ resultado: 'incorporada', itensCriados: 3 })
    expect(conta('item_proposto')).toBe(3)
    const itens = opened.sqlite.prepare("SELECT payload_json FROM item_proposto WHERE tipo = 'lancamento-fatura-santander' ORDER BY id").all().map((l) => JSON.parse((l as { payload_json: string }).payload_json) as { descricao: string; valorReais: number; cartaoObservado: string })
    expect(Object.fromEntries(itens.map((i) => [i.descricao, [i.valorReais, i.cartaoObservado]]))).toEqual({
      'LOJA UM': [100, CARTAO_A],
      'LOJA DOIS': [250, CARTAO_B], // valor decidido pelo usuário, não o da camada de texto
      'LOJA TRES': [30, CARTAO_B] // cartão pela ordem de leitura (a extração por coluna diria A)
    })
    expect(conta('entidade_definitiva')).toBe(3) // promoção automática de sempre
    expect((await obter(documentoFisicoId)).estado).toBe('incorporado')
    expect((await listarFaturasForaDosTotais(opened.db)).has(documentoFisicoId)).toBe(false)

    expect(await incorporarRevisaoSantanderIpc(opened.db, documentoFisicoId)).toMatchObject({ resultado: 'incorporada', itensCriados: 3 })
    expect(conta('item_proposto')).toBe(3)
    expect(conta('entidade_definitiva')).toBe(3)
    expect(conta('santander_revisao_promocao')).toBe(1)
    // Documento incorporado não aceita novas decisões.
    const dois = linhaPorDescricao(await obter(documentoFisicoId), 'LOJA DOIS')
    await expect(decidirLinhaSantanderIpc(opened.db, { registroId: dois.registroId, tipo: 'rejeitada', campos: null, versaoEsperada: 1, chaveSolicitacao: chave() })).rejects.toThrow('documento-ja-incorporado')
    expect((await pendenciasRevisaoSantanderIpc(opened.db))).toEqual({ estado: 'ok', documentos: [] })
  })

  it('reimportar os MESMOS bytes depois da incorporação não duplica nada nem reabre a revisão; reiniciar preserva decisões e incorporação', async () => {
    const { documentoFisicoId } = await importar()
    await revisarTudo(documentoFisicoId)
    await incorporarRevisaoSantanderIpc(opened.db, documentoFisicoId)
    const registros = conta('registro_extraido')

    const segunda = await criarProcessadorComPromocaoAutomatica(opened.db)(construirFaturaSantanderRevisao({ valorLojaDois: '25,00' }), 'de-novo.pdf')
    expect((segunda as { reaproveitado?: boolean }).reaproveitado).toBe(true)
    expect((segunda as { reconciliacao?: string }).reconciliacao).toBe('exata') // incorporada: não está mais retida
    expect(conta('registro_extraido')).toBe(registros)
    expect(conta('item_proposto')).toBe(3)
    expect(conta('entidade_definitiva')).toBe(3)

    await closeDatabase(opened)
    opened = openDatabase(caminho)
    expect(conta('santander_revisao_decisao')).toBe(2)
    expect(conta('item_proposto')).toBe(3)
    expect((await obter(documentoFisicoId)).estado).toBe('incorporado')
    expect(await incorporarRevisaoSantanderIpc(opened.db, documentoFisicoId)).toMatchObject({ resultado: 'incorporada' })
    expect(conta('entidade_definitiva')).toBe(3)
  })

  it('MESMO conteúdo em arquivo de bytes DIFERENTES: a nova apresentação não oferece revisão (já representada) e nada é duplicado', async () => {
    const { documentoFisicoId } = await importar()
    await revisarTudo(documentoFisicoId)
    await incorporarRevisaoSantanderIpc(opened.db, documentoFisicoId)

    const { documentoFisicoId: outro } = await importar({ valorLojaDois: '25,00', bytesDiferentes: true }, 'reexportada.pdf')
    expect(outro).not.toBe(documentoFisicoId)
    expect(conta('item_proposto')).toBe(3) // nada novo é proposto
    // Mesma fatura impressa já com lançamentos nos totais → esta apresentação é só evidência; não há o que decidir nem incorporar.
    expect(await obterRevisaoSantanderIpc(opened.db, outro)).toBeNull()
    expect(await incorporarRevisaoSantanderIpc(opened.db, outro)).toEqual({ resultado: 'recusada', motivo: 'documento-nao-revisavel' })
    expect(conta('item_proposto')).toBe(3)
    expect(conta('entidade_definitiva')).toBe(3)
  })

  it('MESMA fatura impressa (mesmo cabeçalho e resumo) com valores diferentes dos já incorporados: sem revisão própria, nada é criado nem alterado', async () => {
    const { documentoFisicoId } = await importar()
    await revisarTudo(documentoFisicoId)
    await incorporarRevisaoSantanderIpc(opened.db, documentoFisicoId)
    const { documentoFisicoId: outro } = await importar({ valorLojaDois: '25,00', bytesDiferentes: true }, 'reexportada.pdf')
    // Não há como as duas serem a mesma fatura E ambas corretas: a que já está nos totais vale; a outra fica só como evidência.
    expect(await obterRevisaoSantanderIpc(opened.db, outro)).toBeNull()
    expect(conta('item_proposto')).toBe(3)
    expect(conta('entidade_definitiva')).toBe(3)
    expect(conta('santander_revisao_promocao')).toBe(1)
  })
})

describe('revisão assistida Santander — leitura da pendência', () => {
  it('a lista de pendências mostra o documento até a incorporação e sobrevive ao reinício', async () => {
    const { documentoFisicoId } = await importar()
    expect(await pendenciasRevisaoSantanderIpc(opened.db)).toEqual({ estado: 'ok', documentos: [{ documentoFisicoId, nomeArquivo: 'master-sintetica.pdf', estadoDocumento: 'em-revisao', pendentes: 2, totalLinhas: 4 }] })
    await closeDatabase(opened)
    opened = openDatabase(caminho)
    const depois = await pendenciasRevisaoSantanderIpc(opened.db)
    expect(depois.estado === 'ok' && depois.documentos.length).toBe(1)
    const carregada = await carregarRevisao(opened.db, documentoFisicoId)
    expect(carregada?.estadoDocumento).toBe('em-revisao')
  })
})
