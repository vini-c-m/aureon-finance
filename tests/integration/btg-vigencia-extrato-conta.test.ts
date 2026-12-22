import { describe, expect, it, afterEach, beforeEach } from 'vitest'
import { mkdtempSync, rmSync, existsSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { createHash } from 'node:crypto'
import { openDatabase, closeDatabase, type OpenedDatabase } from '../../app/persistence/database.js'
import { criarProcessadorComPersistencia } from '../../app/application/processar-documento.js'
import { identificarDocumentoFisico } from '../../app/domain/documento-fisico.js'
import { derivarContaId } from '../../app/ingestion/btg/escopo-conta-corrente.js'
import {
  listarEscoposExtratoConta,
  listarHistoricoVigenciaExtratoConta,
  listarRendasRecebidasVigentes
} from '../../app/persistence/repositorio-vigencia-extrato-conta.js'
import {
  CONTA_SINTETICA_A,
  CONTA_SINTETICA_B,
  construirBtgSintetico,
  linhasExtratoContaCorrente,
  type MovimentoExtratoSintetico
} from '../unit/ingestion/btg/fixtures.js'

/**
 *  De rendas de investimentos — vigência por documento inteiro dos
 * extratos da Conta Corrente BTG (Modelo A).
 * Fixtures 100% sintéticas; conta, banco e agência fictícios.
 */

const CHAVE = new Uint8Array(32).fill(7)
const DIVIDENDO = 'DIVIDENDOS - À VISTA s/ EMPRESA TESTE ON      NM - TEST3'
const JCP = 'JUROS S/ CAPITAL - À VISTA s/ EMPRESA TESTE ON      NM - TEST3'

let tempDir: string
let opened: OpenedDatabase

beforeEach(() => {
  tempDir = mkdtempSync(path.join(tmpdir(), 'aureon-vigencia-extrato-'))
  opened = openDatabase(path.join(tempDir, 'aureon.db'))
})

afterEach(async () => {
  await closeDatabase(opened)
  if (existsSync(tempDir)) rmSync(tempDir, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 })
})

const br = (iso: string) => `${iso.slice(8, 10)}/${iso.slice(5, 7)}/${iso.slice(2, 4)}`

interface Extrato {
  ini: string
  fim: string
  /** dd/mm/aa hh:mm */
  emitido: string
  abertura: number
  movimentos: MovimentoExtratoSintetico[]
  conta?: typeof CONTA_SINTETICA_A
}

async function bytesDo(e: Extrato): Promise<Uint8Array> {
  return construirBtgSintetico({
    incluirReceita: false,
    incluirContaCorrente: true,
    linhasContaCorrente: linhasExtratoContaCorrente({ inicio: e.ini, fim: e.fim }, e.abertura, e.movimentos),
    capa: { ...(e.conta ?? CONTA_SINTETICA_A), periodoInicio: br(e.ini), periodoFim: br(e.fim), emitidoEm: e.emitido }
  })
}

const fechamento = (e: Extrato) => Math.round((e.abertura + e.movimentos.reduce((s, m) => s + m.valor, 0)) * 100) / 100

const MAIO: Extrato = {
  ini: '2026-05-01',
  fim: '2026-05-31',
  emitido: '01/06/26 09:00',
  abertura: 100,
  movimentos: [
    { data: '2026-05-05', descricao: DIVIDENDO, valor: 10 },
    { data: '2026-05-10', descricao: JCP, valor: 20 }
  ]
}

async function processar(e: Extrato) {
  const bytes = await bytesDo(e)
  const processar = criarProcessadorComPersistencia(opened.db, { chaveIdentidadeConta: CHAVE })
  await processar(bytes, 'qualquer-nome.xlsx')
  return identificarDocumentoFisico(bytes).id
}

const estadoDe = async (id: string) => (await listarEscoposExtratoConta(opened.db)).find((x) => x.documentoFisicoId === id)!

describe('vigência dos extratos da Conta Corrente BTG (Modelo A)', () => {
  it('primeiro extrato da conta vira vigente; registros persistidos e legíveis', async () => {
    const id = await processar(MAIO)
    const escopo = await estadoDe(id)
    expect(escopo).toMatchObject({ estado: 'vigente', periodoInicio: '2026-05-01', periodoFim: '2026-05-31', emitidoEm: '2026-06-01 09:00', alertas: [] })
    const rendas = await listarRendasRecebidasVigentes(opened.db)
    expect(rendas.map((r) => [r.natureza, r.dataCredito, r.valorCreditado])).toEqual([
      ['Dividendo', '2026-05-05', '10.00'],
      ['JurosSobreCapital', '2026-05-10', '20.00']
    ])
  })

  it('extrato consecutivo sem sobreposição coexiste; emenda de saldo consistente não gera alerta', async () => {
    const a = await processar(MAIO)
    const junho: Extrato = {
      ini: '2026-06-01',
      fim: '2026-06-30',
      emitido: '01/07/26 09:00',
      abertura: fechamento(MAIO),
      movimentos: [{ data: '2026-06-03', descricao: DIVIDENDO, valor: 5 }]
    }
    const b = await processar(junho)
    expect((await estadoDe(a)).estado).toBe('vigente')
    expect(await estadoDe(b)).toMatchObject({ estado: 'vigente', alertas: [] })
    expect(await listarRendasRecebidasVigentes(opened.db)).toHaveLength(3)
    expect(await listarRendasRecebidasVigentes(opened.db, { ano: 2026, mes: 6 })).toHaveLength(1)
  })

  it('emenda de saldo divergente entre extratos adjacentes vira ALERTA (consistência), nunca bloqueio nem identidade', async () => {
    await processar(MAIO)
    const b = await processar({
      ini: '2026-06-01',
      fim: '2026-06-30',
      emitido: '01/07/26 09:00',
      abertura: 999,
      movimentos: [{ data: '2026-06-03', descricao: DIVIDENDO, valor: 5 }]
    })
    expect(await estadoDe(b)).toMatchObject({ estado: 'vigente', alertas: ['emenda-saldo-divergente-esquerda'] })
  })

  it('mesmo arquivo reapresentado: idempotente (mesmo estado, sem novo histórico nem registros)', async () => {
    const bytes = await bytesDo(MAIO)
    const processar = criarProcessadorComPersistencia(opened.db, { chaveIdentidadeConta: CHAVE })
    await processar(bytes, 'a.xlsx')
    const id = identificarDocumentoFisico(bytes).id
    const historicoAntes = await listarHistoricoVigenciaExtratoConta(opened.db, id)
    await processar(bytes, 'nome-diferente.xlsx')
    expect(await listarHistoricoVigenciaExtratoConta(opened.db, id)).toEqual(historicoAntes)
    expect(await listarEscoposExtratoConta(opened.db)).toHaveLength(1)
    expect(await listarRendasRecebidasVigentes(opened.db)).toHaveLength(2)
  })

  it('nova emissão do MESMO intervalo e da MESMA conta substitui a anterior; histórico preservado; leitura nunca soma o substituído', async () => {
    const antigo = await processar(MAIO)
    const reemissao: Extrato = {
      ...MAIO,
      emitido: '16/06/26 14:47',
      movimentos: [
        { data: '2026-05-05', descricao: DIVIDENDO, valor: 11 },
        { data: '2026-05-10', descricao: JCP, valor: 20 },
        { data: '2026-05-20', descricao: DIVIDENDO, valor: 3 }
      ]
    }
    const novo = await processar(reemissao)

    expect(await estadoDe(antigo)).toMatchObject({ estado: 'substituido', substituidoPor: novo, motivo: 'substituido-por-emissao-mais-recente' })
    expect(await estadoDe(novo)).toMatchObject({ estado: 'vigente' })

    const rendas = await listarRendasRecebidasVigentes(opened.db)
    expect(rendas).toHaveLength(3)
    expect(new Set(rendas.map((r) => r.documentoFisicoId))).toEqual(new Set([novo]))
    expect(rendas.map((r) => r.valorCreditado)).toEqual(['11.00', '20.00', '3.00'])

    // Nada apagado: os registros da emissão anterior seguem no banco, só fora da leitura.
    const registrosNoBanco = await opened.db
      .selectFrom('registro_extraido as re')
      .innerJoin('documento_processamento as dp', 'dp.id', 're.processamento_id')
      .select('dp.documento_fisico_id as doc')
      .where('re.tipo', '=', 'btg-renda-recebida-conta-corrente')
      .execute()
    expect(registrosNoBanco.filter((r) => r.doc === antigo)).toHaveLength(2)

    expect(await listarHistoricoVigenciaExtratoConta(opened.db, antigo)).toMatchObject([
      { estado_anterior: null, estado_novo: 'vigente' },
      { estado_anterior: 'vigente', estado_novo: 'substituido', motivo: 'substituido-por-emissao-mais-recente', relacionado_documento_id: novo }
    ])
    expect(await listarHistoricoVigenciaExtratoConta(opened.db, novo)).toMatchObject([
      { estado_anterior: null, estado_novo: 'vigente', relacionado_documento_id: antigo }
    ])
  })

  it('emissão mais ANTIGA do mesmo intervalo chegando depois não vira vigente (fica substituída); empate de emissão vira conflito', async () => {
    const vigente = await processar({ ...MAIO, emitido: '16/06/26 14:47' })
    const antiga = await processar({ ...MAIO, emitido: '02/06/26 10:00', movimentos: [{ data: '2026-05-05', descricao: DIVIDENDO, valor: 99 }] })
    expect(await estadoDe(antiga)).toMatchObject({ estado: 'substituido', substituidoPor: vigente, motivo: 'emissao-anterior-a-vigente' })

    const empate = await processar({ ...MAIO, emitido: '16/06/26 14:47', movimentos: [{ data: '2026-05-05', descricao: DIVIDENDO, valor: 77 }] })
    expect(await estadoDe(empate)).toMatchObject({ estado: 'conflito', motivo: 'emissao-empatada' })
    expect((await estadoDe(vigente)).estado).toBe('vigente')
    expect((await listarRendasRecebidasVigentes(opened.db)).map((r) => r.documentoFisicoId)).toEqual([vigente, vigente])
  })

  it('sobreposição parcial: candidato em conflito com evidência assistida; nada do candidato participa da leitura; vigente intacto', async () => {
    const a = await processar({ ...MAIO, ini: '2026-05-01', fim: '2026-05-25', emitido: '01/06/26 09:00' })
    const bMov: MovimentoExtratoSintetico[] = [
      { data: '2026-05-20', descricao: DIVIDENDO, valor: 8 },
      { data: '2026-05-28', descricao: JCP, valor: 4 }
    ]
    const b = await processar({ ini: '2026-05-17', fim: '2026-05-30', emitido: '16/06/26 10:00', abertura: 130, movimentos: bMov })

    const conflito = await estadoDe(b)
    expect(conflito).toMatchObject({ estado: 'conflito', motivo: 'sobreposicao-parcial' })
    expect((await estadoDe(a)).estado).toBe('vigente')

    const ev = conflito.evidencia as {
      apenasApoioADecisaoHumana: boolean
      sobrepostos: { documentoFisicoId: string; tipo: string; sobreposicao: { inicio: string; fim: string }; diasComparados: { data: string; igual: boolean }[]; emendaNoInicioDaSobreposicao: { dia: string; igual: boolean } }[]
      cobertura: { mantendoVigentes: { inicio: string; fim: string }[]; adotandoCandidato: { inicio: string; fim: string }[]; diasSemCoberturaSeAdotarCandidato: { inicio: string; fim: string }[] }
    }
    expect(ev.apenasApoioADecisaoHumana).toBe(true)
    expect(ev.sobrepostos).toHaveLength(1)
    expect(ev.sobrepostos[0]).toMatchObject({ documentoFisicoId: a, tipo: 'parcial-direita', sobreposicao: { inicio: '2026-05-17', fim: '2026-05-25' } })
    expect(ev.sobrepostos[0]!.emendaNoInicioDaSobreposicao.dia).toBe('2026-05-16')
    expect(ev.sobrepostos[0]!.diasComparados.length).toBeGreaterThan(0)
    expect(ev.cobertura.mantendoVigentes).toEqual([{ inicio: '2026-05-01', fim: '2026-05-25' }])
    expect(ev.cobertura.adotandoCandidato).toEqual([{ inicio: '2026-05-17', fim: '2026-05-30' }])
    expect(ev.cobertura.diasSemCoberturaSeAdotarCandidato).toEqual([{ inicio: '2026-05-01', fim: '2026-05-16' }])

    const rendas = await listarRendasRecebidasVigentes(opened.db)
    expect(rendas.every((r) => r.documentoFisicoId === a)).toBe(true)
  })

  it('O superconjunto com os mesmos lançamentos substitui as metades; o contido DIVERGENTE vai para conflito, sem composição', async () => {
    const metade1 = await processar({ ini: '2026-05-01', fim: '2026-05-15', emitido: '01/06/26 09:00', abertura: 0, movimentos: [{ data: '2026-05-02', descricao: DIVIDENDO, valor: 1 }] })
    const metade2 = await processar({ ini: '2026-05-16', fim: '2026-05-31', emitido: '01/06/26 09:05', abertura: 1, movimentos: [{ data: '2026-05-20', descricao: DIVIDENDO, valor: 2 }] })
    const inteiro = await processar({ ini: '2026-05-01', fim: '2026-05-31', emitido: '20/06/26 09:00', abertura: 0, movimentos: [{ data: '2026-05-02', descricao: DIVIDENDO, valor: 1 }, { data: '2026-05-20', descricao: DIVIDENDO, valor: 2 }] })
    expect(await estadoDe(inteiro)).toMatchObject({ estado: 'vigente' })
    expect(await estadoDe(metade1)).toMatchObject({ estado: 'substituido', motivo: 'substituido-por-extrato-mais-completo', substituidoPor: inteiro })
    const contido = await processar({ ini: '2026-05-05', fim: '2026-05-10', emitido: '21/06/26 09:00', abertura: 1, movimentos: [{ data: '2026-05-06', descricao: DIVIDENDO, valor: 4 }] })
    expect(await estadoDe(contido)).toMatchObject({ estado: 'conflito', motivo: 'sobreposicao-parcial' })
    expect((await estadoDe(metade2)).estado).toBe('substituido')
    expect((await listarRendasRecebidasVigentes(opened.db)).map((r) => r.documentoFisicoId)).toEqual([inteiro, inteiro]) // contado uma única vez
  })

  const CURTO: Extrato = { ini: '2026-05-01', fim: '2026-05-15', emitido: '16/05/26 09:00', abertura: 100, movimentos: [{ data: '2026-05-05', descricao: DIVIDENDO, valor: 10 }, { data: '2026-05-10', descricao: JCP, valor: 20 }] }
  const lidos = async () => (await listarRendasRecebidasVigentes(opened.db)).map((r) => `${r.dataCredito}|${r.valorCentavos}`)

  it.each([['curto depois longo', [CURTO, MAIO]], ['longo depois curto', [MAIO, CURTO]]] as const)('Mesmos lançamentos no período comum — vale o que cobre mais, em qualquer ordem (%s)', async (_nome, ordem) => {
    const ids = new Map<Extrato, string>()
    for (const e of ordem) ids.set(e, await processar(e))
    expect((await estadoDe(ids.get(MAIO)!)).estado).toBe('vigente')
    expect(await estadoDe(ids.get(CURTO)!)).toMatchObject({ estado: 'substituido', substituidoPor: ids.get(MAIO) })
    expect(await lidos()).toEqual(['2026-05-05|1000', '2026-05-10|2000'])
  })

  it('Mesmos totais diários com LANÇAMENTOS diferentes não são equivalentes — continua em conflito', async () => {
    const curto = await processar({ ...CURTO, movimentos: [{ data: '2026-05-05', descricao: JCP, valor: 10 }, { data: '2026-05-10', descricao: JCP, valor: 20 }] })
    const longo = await processar(MAIO)
    expect((await estadoDe(curto)).estado).toBe('vigente')
    expect((await estadoDe(longo)).estado).toBe('conflito')
  })

  it('Vigente com decisão humana nunca é substituído sozinho', async () => {
    const curto = await processar(CURTO)
    await opened.db
      .insertInto('renda_pendente_qualificacao_decisao')
      .values({ documento_fisico_id: curto, aba: 'x', linha: 1, decisao: 'a-vista', evidencia: 'sintética', chave_solicitacao: 'k1', estado: 'ativa', versao: 1, criado_em: '2026-06-01', atualizado_em: '2026-06-01' })
      .execute()
    const longo = await processar(MAIO)
    expect((await estadoDe(curto)).estado).toBe('vigente')
    expect((await estadoDe(longo)).estado).toBe('conflito')
  })

  it('Conflito aberto que um extrato completo passa a cobrir com os mesmos lançamentos deixa de ser pergunta', async () => {
    const a = await processar({ ...CURTO, fim: '2026-05-07', movimentos: [CURTO.movimentos[0]!] })
    const b = await processar({ ini: '2026-05-06', fim: '2026-05-12', emitido: '13/05/26 09:00', abertura: 110, movimentos: [CURTO.movimentos[1]!] })
    expect((await estadoDe(b)).estado).toBe('conflito')
    const inteiro = await processar(MAIO)
    expect((await estadoDe(inteiro)).estado).toBe('vigente')
    expect((await estadoDe(a)).estado).toBe('substituido')
    expect(await estadoDe(b)).toMatchObject({ estado: 'substituido', motivo: 'contido-em-vigente', substituidoPor: inteiro })
  })

  it('lacuna entre períodos: ambos vigentes, sem cobertura inventada e sem alerta de emenda', async () => {
    const a = await processar(MAIO)
    const c = await processar({ ini: '2026-07-01', fim: '2026-07-31', emitido: '01/08/26 09:00', abertura: 5000, movimentos: [{ data: '2026-07-04', descricao: DIVIDENDO, valor: 2 }] })
    expect((await estadoDe(a)).estado).toBe('vigente')
    expect(await estadoDe(c)).toMatchObject({ estado: 'vigente', alertas: [] })
    const rendasJun = await listarRendasRecebidasVigentes(opened.db, { ano: 2026, mes: 6 }); expect([...rendasJun]).toEqual([]); expect(rendasJun.contasSuspensas).toEqual([])
  })

  it('lançamentos idênticos legítimos no mesmo documento seguem como fatos distintos, inclusive após substituição', async () => {
    const tres: MovimentoExtratoSintetico[] = [
      { data: '2026-05-29', descricao: DIVIDENDO, valor: 42.39 },
      { data: '2026-05-29', descricao: DIVIDENDO, valor: 42.39 },
      { data: '2026-05-29', descricao: DIVIDENDO, valor: 42.39 }
    ]
    await processar({ ...MAIO, movimentos: tres })
    const antes = await listarRendasRecebidasVigentes(opened.db)
    expect(antes).toHaveLength(3)
    expect(antes.map((r) => r.provenancia.linha)).toEqual([14, 15, 16])

    await processar({ ...MAIO, emitido: '16/06/26 14:47', movimentos: tres })
    const depois = await listarRendasRecebidasVigentes(opened.db)
    expect(depois).toHaveLength(3) // nunca 6 (duas emissões) nem 1 (colapso de idênticos)
  })

  it('rollback: falha REAL durante a troca de vigência reverte tudo (documento novo, registros e escopo); vigente anterior intacto', async () => {
    const antigo = await processar(MAIO)
    const versaoAntes = (await estadoDe(antigo)).versao

    // Falha real de banco no meio da troca: o histórico da substituição é rejeitado por um trigger.
    opened.sqlite.exec(`
      CREATE TRIGGER falha_troca_vigencia BEFORE INSERT ON extrato_conta_escopo_historico
      WHEN NEW.estado_novo = 'substituido'
      BEGIN SELECT RAISE(ABORT, 'falha simulada na troca de vigência'); END;
    `)

    const reemissao: Extrato = { ...MAIO, emitido: '16/06/26 14:47', movimentos: [{ data: '2026-05-05', descricao: DIVIDENDO, valor: 50 }] }
    const bytesNovo = await bytesDo(reemissao)
    const idNovo = identificarDocumentoFisico(bytesNovo).id
    const processador = criarProcessadorComPersistencia(opened.db, { chaveIdentidadeConta: CHAVE })
    await expect(processador(bytesNovo)).rejects.toThrow(/falha simulada/)

    expect(await estadoDe(antigo)).toMatchObject({ estado: 'vigente', versao: versaoAntes, substituidoPor: null })
    expect((await listarEscoposExtratoConta(opened.db)).find((e) => e.documentoFisicoId === idNovo)).toBeUndefined()
    const processamentosRenda = await opened.db
      .selectFrom('documento_processamento')
      .select('id')
      .where('documento_fisico_id', '=', idNovo)
      .where('capacidade', '=', 'renda-recebida')
      .execute()
    expect(processamentosRenda).toEqual([]) // só a capacidade que falhou é revertida; as demais seguem sua própria transação
    expect((await listarRendasRecebidasVigentes(opened.db)).map((r) => r.documentoFisicoId)).toEqual([antigo, antigo])

    // Removida a causa, a mesma emissão é aplicada normalmente (nada ficou meio-aplicado).
    opened.sqlite.exec('DROP TRIGGER falha_troca_vigencia')
    await processador(bytesNovo)
    expect((await estadoDe(idNovo)).estado).toBe('vigente')
    expect((await estadoDe(antigo)).estado).toBe('substituido')
  })

  it('isolamento entre contas: mesmo intervalo em contas diferentes coexiste, cada uma com seu identificador técnico', async () => {
    const a = await processar(MAIO)
    const b = await processar({ ...MAIO, conta: CONTA_SINTETICA_B, emitido: '16/06/26 14:47', movimentos: [{ data: '2026-05-06', descricao: DIVIDENDO, valor: 7 }] })
    const ea = await estadoDe(a)
    const eb = await estadoDe(b)
    expect(ea.estado).toBe('vigente')
    expect(eb.estado).toBe('vigente')
    expect(ea.contaId).not.toBe(eb.contaId)
    expect(new Set((await listarRendasRecebidasVigentes(opened.db)).map((r) => r.documentoFisicoId))).toEqual(new Set([a, b]))
  })

  it('extrato com integridade quebrada é preservado como REJEITADO e nunca lido', async () => {
    const bytes = await construirBtgSintetico({
      incluirReceita: false,
      incluirContaCorrente: true,
      linhasContaCorrente: linhasExtratoContaCorrente({ inicio: '2026-05-01', fim: '2026-05-31' }, 100, MAIO.movimentos).map((l, i) => (i === 2 ? { ...l, saldo: 1 } : l)),
      capa: { ...CONTA_SINTETICA_A, periodoInicio: '01/05/26', periodoFim: '31/05/26', emitidoEm: '01/06/26 09:00' }
    })
    const processar = criarProcessadorComPersistencia(opened.db, { chaveIdentidadeConta: CHAVE })
    await processar(bytes)
    const id = identificarDocumentoFisico(bytes).id
    expect(await estadoDe(id)).toMatchObject({ estado: 'rejeitado', motivo: 'integridade: corrente-de-saldo-quebrada' })
    const rendasTodas = await listarRendasRecebidasVigentes(opened.db); expect([...rendasTodas]).toEqual([]); expect(rendasTodas.contasSuspensas).toEqual([])
    const registros = await opened.db.selectFrom('registro_extraido').select('id').where('tipo', '=', 'btg-renda-recebida-conta-corrente').execute()
    expect(registros).toHaveLength(2) // preservados como evidência
  })

  it('sem chave de identidade da conta a capacidade falha de forma segura e nada é persistido', async () => {
    const bytes = await bytesDo(MAIO)
    const processar = criarProcessadorComPersistencia(opened.db)
    const r = await processar(bytes)
    if (!r.reconhecido || r.modelo !== 'multi-capacidade') return expect.fail('esperava multi-capacidade')
    expect(r.capacidades.find((c) => c.capacidade === 'renda-recebida')?.sucesso).toBe(false)
    expect(await opened.db.selectFrom('extrato_conta_escopo').select('documento_fisico_id').execute()).toEqual([])
    expect(await opened.db.selectFrom('registro_extraido').select('id').where('tipo', '=', 'btg-renda-recebida-conta-corrente').execute()).toEqual([])
  })

  it('nenhum dado pessoal em claro é persistido: conta só como HMAC dependente da chave; nome de arquivo e Capa não vazam', async () => {
    await processar(MAIO)
    const tabelas = ['extrato_conta_escopo', 'extrato_conta_escopo_historico', 'registro_extraido', 'documento_processamento'] as const
    let dump = ''
    for (const t of tabelas) dump += JSON.stringify(await opened.db.selectFrom(t).selectAll().execute())
    for (const proibido of [CONTA_SINTETICA_A.agencia, CONTA_SINTETICA_A.conta, 'Conta Controle', 'Agência']) {
      expect(dump).not.toContain(proibido)
    }
    const [escopo] = await listarEscoposExtratoConta(opened.db)
    expect(escopo!.contaId).toMatch(/^[0-9a-f]{64}$/)
    expect(escopo!.contaId).toBe(derivarContaId(CHAVE, CONTA_SINTETICA_A.agencia, CONTA_SINTETICA_A.conta))
    expect(escopo!.contaId).not.toBe(derivarContaId(new Uint8Array(32).fill(9), CONTA_SINTETICA_A.agencia, CONTA_SINTETICA_A.conta))
    expect(escopo!.contaId).not.toBe(createHash('sha256').update(CONTA_SINTETICA_A.conta).digest('hex'))
  })
})
