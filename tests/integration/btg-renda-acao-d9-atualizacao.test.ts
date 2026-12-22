import { describe, expect, it, afterEach, beforeEach, vi } from 'vitest'
import { mkdtempSync, rmSync, existsSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { openDatabase, closeDatabase, type OpenedDatabase } from '../../app/persistence/database.js'
import { reprocessarRendaRecebidaBtg } from '../../app/application/processar-documento.js'
import { criarProcessadorComPromocaoAutomatica } from '../../app/application/processar-documento-completo.js'
import { identificarDocumentoFisico } from '../../app/domain/documento-fisico.js'
import {
  agendarAtualizacaoBtg,
  atualizarProcessamentoBtg,
  documentosBtgComRendaDesatualizada,
  type DependenciasAtualizacaoBtg,
  type ImpedimentoEscrita,
  type ResultadoAtualizacaoBtg,
  type TravasEscritaDocumental
} from '../../app/application/atualizar-processamento-btg.js'
import { listarRendasRecebidasVigentes } from '../../app/persistence/repositorio-vigencia-extrato-conta.js'
import { versaoAtual } from '../../app/persistence/versoes-processamento.js'
import { CONTA_SINTETICA_A, construirBtgSintetico, linhasExtratoContaCorrente } from '../unit/ingestion/btg/fixtures.js'

const CHAVE = new Uint8Array(32).fill(7)

/**
 * Rendimento da própria ação ("RENDIMENTOS - À VISTA s/ <ação>" e "RENDIMENTOS - ALUGUEL s/ <ação>") é renda recebida. Extratos importados em versão
 * anterior são relidos sozinhos a partir da cópia privada, sem duplicar nada, idempotentemente, SÓ na capacidade desatualizada e respeitando as travas de escrita. O estado
 * inicial é montado com o MESMO processador do aplicativo (com promoção automática) e o diff cobre TODAS as tabelas. Fixtures 100% sintéticas.
 */

let tempDir: string
let opened: OpenedDatabase

/** Banco descartável só para os blocos que usam banco (o agendador não precisa e usa relógio falso). */
function comBancoDescartavel() {
  beforeEach(() => {
    tempDir = mkdtempSync(path.join(tmpdir(), 'aureon-btg-d9-'))
    opened = openDatabase(path.join(tempDir, 'aureon.db'))
  })
  afterEach(async () => {
    await closeDatabase(opened)
    if (existsSync(tempDir)) rmSync(tempDir, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 })
  })
}

async function documento() {
  return construirBtgSintetico({
    incluirContaCorrente: true,
    linhasContaCorrente: linhasExtratoContaCorrente({ inicio: '2026-03-01', fim: '2026-03-31' }, 100, [
      { data: '2026-03-02', descricao: 'DIVIDENDOS - À VISTA s/ EMPRESA TESTE ON      NM - TEST3', valor: 10 },
      { data: '2026-03-04', descricao: 'RENDIMENTOS - À VISTA s/ FII TESTE    CI - TSTF11', valor: 3 },
      { data: '2026-03-05', descricao: 'RENDIMENTOS - À VISTA s/ EMPRESA TESTE ON      NM - TEST3', valor: 2.07 },
      { data: '2026-03-06', descricao: 'RENDIMENTOS - ALUGUEL s/ EMPRESA TESTE ON      NM - TEST3', valor: 5 },
      { data: '2026-03-09', descricao: 'RENDIMENTOS - ALUGUEL s/ FII TESTE    CI - TSTF11', valor: 1 }
    ]),
    capa: { ...CONTA_SINTETICA_A, periodoInicio: '01/03/26', periodoFim: '31/03/26', emitidoEm: '16/06/26 14:47' }
  })
}

const ESPERADAS = ['Dividendo:1000', 'RendimentoAcao:207', 'RendimentoAcao:500', 'RendimentoFii:300']
const naturezasVigentes = async () => (await listarRendasRecebidasVigentes(opened.db)).map((r) => `${r.natureza}:${r.valorCentavos}`).sort()

/** Importa pelo processador do aplicativo (com promoção automática), como em produção. */
async function importarComoApp(bytes: Uint8Array) {
  const processar = criarProcessadorComPromocaoAutomatica(opened.db, { chaveIdentidadeConta: CHAVE })
  const r = await processar(bytes)
  expect(r.reconhecido).toBe(true)
  return processar
}

/** Simula a instalação anterior: a leitura vigente de renda recebida é de `versao` e não tem os créditos de ação (a versão antiga os ignorava). */
async function rebaixarParaVersao(id: string, versao: number, apagarAcoes: boolean) {
  const procs = await opened.db.selectFrom('documento_processamento').select('id').where('documento_fisico_id', '=', id).where('capacidade', '=', 'renda-recebida').execute()
  expect(procs).toHaveLength(1)
  if (apagarAcoes) {
    const linhas = await opened.db.selectFrom('registro_extraido').select(['id', 'payload_json']).where('processamento_id', '=', procs[0]!.id).where('tipo', '=', 'btg-renda-recebida-conta-corrente').execute()
    for (const l of linhas.filter((x) => JSON.parse(x.payload_json).natureza === 'RendimentoAcao')) await opened.db.deleteFrom('registro_extraido').where('id', '=', l.id).execute()
  }
  await opened.db.updateTable('documento_processamento').set({ processamento_versao: versao }).where('id', '=', procs[0]!.id).execute()
}

/** Todas as linhas de todas as tabelas, como texto canônico. */
function fotografar(): Map<string, string[]> {
  const nomes = (opened.sqlite.prepare("SELECT name FROM sqlite_master WHERE type='table' AND name NOT LIKE 'sqlite_%'").all() as { name: string }[]).map((n) => n.name)
  return new Map(nomes.map((n) => [n, (opened.sqlite.prepare(`SELECT * FROM "${n}"`).all() as Record<string, unknown>[]).map((r) => JSON.stringify(r)).sort()]))
}

function travas(inicial: ImpedimentoEscrita | null = null) {
  const estado = { impedimento: inicial, reservas: 0, liberacoes: 0 }
  const t: TravasEscritaDocumental = {
    impedimento: () => estado.impedimento,
    reservar: () => { estado.reservas += 1; return () => { estado.liberacoes += 1 } }
  }
  return { t, estado }
}

const dependencias = (bytes: Uint8Array, t: TravasEscritaDocumental, extra: Partial<DependenciasAtualizacaoBtg> = {}): DependenciasAtualizacaoBtg => ({
  db: opened.db,
  reprocessar: (b) => reprocessarRendaRecebidaBtg(opened.db, b, { chaveIdentidadeConta: CHAVE }),
  lerCopia: () => bytes,
  travas: t,
  ...extra
})

describe('Rendimento da ação como renda recebida', () => {
  comBancoDescartavel()

  it('importação nova: entram os rendimentos da ação (à vista E emprestada); o de FII emprestado continua fora', async () => {
    await importarComoApp(await documento())
    expect(await naturezasVigentes()).toEqual(ESPERADAS)
    expect(await documentosBtgComRendaDesatualizada(opened.db)).toEqual([])
  })
})

describe('atualização de extratos já importados', () => {
  comBancoDescartavel()

  for (const [rotulo, versaoAntiga, apagarAcoes] of [['versão 4 (22d10e3: sem nenhum rendimento de ação)', 4, true], ['versão 5 (candidato intermediário)', 5, false]] as const) {
    it(`${rotulo}: relê só a renda recebida, sem duplicar; fora de documento_processamento/registro_extraido NENHUMA linha de nenhuma tabela muda; 2ª execução não faz nada`, async () => {
      const bytes = await documento()
      const id = identificarDocumentoFisico(bytes).id
      await importarComoApp(bytes)
      await rebaixarParaVersao(id, versaoAntiga, apagarAcoes)
      expect(await documentosBtgComRendaDesatualizada(opened.db)).toEqual([id])
      const antes = fotografar()

      const { t, estado } = travas()
      expect(await atualizarProcessamentoBtg(dependencias(bytes, t))).toEqual({ desatualizados: 1, atualizados: 1, semCopia: 0, falhas: 0, impedimento: null })
      expect(estado).toMatchObject({ reservas: 1, liberacoes: 1 })

      expect(await naturezasVigentes()).toEqual(ESPERADAS) // nada duplicado: a leitura usa só a versão mais recente
      const depois = fotografar()
      expect([...depois.keys()]).toEqual([...antes.keys()])
      for (const [tabela, linhas] of antes) {
        if (tabela === 'documento_processamento' || tabela === 'registro_extraido') {
          for (const linha of linhas) expect(depois.get(tabela)).toContain(linha) // nada apagado nem alterado: só acréscimos
        } else expect(depois.get(tabela), tabela).toEqual(linhas)
      }
      const versoes = await opened.db.selectFrom('documento_processamento').select('processamento_versao').where('documento_fisico_id', '=', id).where('capacidade', '=', 'renda-recebida').execute()
      expect(versoes.map((v) => v.processamento_versao).sort()).toEqual([versaoAntiga, versaoAtual('btg', 'renda-recebida')])
      // o único processamento novo é o de renda recebida
      const novos = await opened.db.selectFrom('documento_processamento').select(['capacidade', 'processamento_versao']).where('processamento_versao', '=', versaoAtual('btg', 'renda-recebida')).execute()
      expect(novos.map((n) => n.capacidade)).toEqual(['renda-recebida'])

      expect(await atualizarProcessamentoBtg(dependencias(bytes, travas().t))).toEqual({ desatualizados: 0, atualizados: 0, semCopia: 0, falhas: 0, impedimento: null })
      expect(fotografar()).toEqual(depois)
    })
  }

  it('sem cópia privada: nada muda e o documento segue desatualizado (a reapresentação do arquivo atualiza); sem repetir a tentativa na mesma execução', async () => {
    const bytes = await documento()
    const id = identificarDocumentoFisico(bytes).id
    await importarComoApp(bytes)
    await rebaixarParaVersao(id, 5, false)
    const antes = fotografar()
    const semRetentativa = new Set<string>()
    const deps = dependencias(bytes, travas().t, { lerCopia: () => { throw new Error('sem cópia') }, semRetentativa })
    expect(await atualizarProcessamentoBtg(deps)).toEqual({ desatualizados: 1, atualizados: 0, semCopia: 1, falhas: 0, impedimento: null })
    expect(await atualizarProcessamentoBtg(deps)).toEqual({ desatualizados: 0, atualizados: 0, semCopia: 0, falhas: 0, impedimento: null })
    expect(fotografar()).toEqual(antes)
  })

  it('cópia de outro conteúdo: recusada como falha, nada é gravado', async () => {
    const bytes = await documento()
    const id = identificarDocumentoFisico(bytes).id
    await importarComoApp(bytes)
    await rebaixarParaVersao(id, 5, false)
    const antes = fotografar()
    const outro = await construirBtgSintetico({ incluirContaCorrente: true, linhasContaCorrente: [], capa: { ...CONTA_SINTETICA_A, periodoInicio: '01/04/26', periodoFim: '30/04/26', emitidoEm: '16/06/26 14:47' } })
    expect(await atualizarProcessamentoBtg(dependencias(bytes, travas().t, { lerCopia: () => outro }))).toMatchObject({ falhas: 1, atualizados: 0 })
    expect(fotografar()).toEqual(antes)
  })

  it('sem a chave de identidade da instalação nada é gravado', async () => {
    const bytes = await documento()
    await importarComoApp(bytes)
    await rebaixarParaVersao(identificarDocumentoFisico(bytes).id, 5, false)
    const antes = fotografar()
    expect(await reprocessarRendaRecebidaBtg(opened.db, bytes, {})).toBe('sem-chave')
    expect(await reprocessarRendaRecebidaBtg(opened.db, bytes, { chaveIdentidadeConta: new Uint8Array(32).fill(9) })).toBe('sem-chave')
    expect(fotografar()).toEqual(antes)
  })
})

describe('travas de escrita', () => {
  comBancoDescartavel()

  for (const impedimento of ['continuidade', 'pin', 'backup', 'ocupado'] as const) {
    it(`"${impedimento}": nada é lido, reservado nem gravado`, async () => {
      const bytes = await documento()
      await importarComoApp(bytes)
      await rebaixarParaVersao(identificarDocumentoFisico(bytes).id, 5, false)
      const antes = fotografar()
      const lerCopia = vi.fn(() => bytes)
      const { t, estado } = travas(impedimento)
      expect(await atualizarProcessamentoBtg(dependencias(bytes, t, { lerCopia }))).toMatchObject({ impedimento, atualizados: 0 })
      expect(estado.reservas).toBe(0)
      expect(lerCopia).not.toHaveBeenCalled()
      expect(fotografar()).toEqual(antes)
    })
  }

  it('a vaga é liberada mesmo quando a releitura falha', async () => {
    const bytes = await documento()
    await importarComoApp(bytes)
    await rebaixarParaVersao(identificarDocumentoFisico(bytes).id, 5, false)
    const { t, estado } = travas()
    expect(await atualizarProcessamentoBtg(dependencias(bytes, t, { reprocessar: async () => { throw new Error('falha') } }))).toMatchObject({ falhas: 1 })
    expect(estado).toMatchObject({ reservas: 1, liberacoes: 1 })
  })

  it('documento excluído entre a listagem e a vaga NÃO volta; a releitura estreita também recusa documento excluído', async () => {
    const bytes = await documento()
    const id = identificarDocumentoFisico(bytes).id
    await importarComoApp(bytes)
    await rebaixarParaVersao(id, 5, false)
    // Mesma marcação que a exclusão lógica faz (`excluido_em` + versão negativa), aplicada no instante em que a vaga é reservada.
    const excluir = () => opened.sqlite.prepare("UPDATE documento_processamento SET excluido_em = '2026-11-26T00:00:00.000Z', processamento_versao = -id WHERE documento_fisico_id = ?").run(id)
    const lerCopia = vi.fn(() => bytes)
    const t: TravasEscritaDocumental = { impedimento: () => null, reservar: () => { excluir(); return () => undefined } }
    expect(await atualizarProcessamentoBtg(dependencias(bytes, t, { lerCopia }))).toMatchObject({ desatualizados: 1, atualizados: 0, falhas: 0 })
    expect(lerCopia).not.toHaveBeenCalled()
    const depois = fotografar()
    expect(await reprocessarRendaRecebidaBtg(opened.db, bytes, { chaveIdentidadeConta: CHAVE })).toBe('nao-aplicavel')
    expect(fotografar()).toEqual(depois)
    expect(await naturezasVigentes()).toEqual([])
  })
})

describe('agendamento', () => {
  afterEach(() => { vi.useRealTimers() })

  const resultado = (impedimento: ImpedimentoEscrita | null, atualizados = 0): ResultadoAtualizacaoBtg => ({ desatualizados: 1, atualizados, semCopia: 0, falhas: 0, impedimento })

  it('com trava temporária tenta de novo (um temporizador por vez) e para ao concluir', async () => {
    vi.useFakeTimers()
    const executar = vi.fn().mockResolvedValueOnce(resultado('pin')).mockResolvedValueOnce(resultado('backup')).mockResolvedValueOnce(resultado('ocupado')).mockResolvedValue(resultado(null, 1))
    const aoTerminar = vi.fn()
    agendarAtualizacaoBtg({ executar, aoTerminar, atrasoInicialMs: 10, intervaloRetentativaMs: 100 })
    expect(vi.getTimerCount()).toBe(1)
    await vi.advanceTimersByTimeAsync(10)
    expect(executar).toHaveBeenCalledTimes(1)
    expect(vi.getTimerCount()).toBe(1)
    await vi.advanceTimersByTimeAsync(300)
    expect(executar).toHaveBeenCalledTimes(4)
    expect(aoTerminar).toHaveBeenCalledOnce()
    expect(aoTerminar.mock.calls[0]![0]).toMatchObject({ atualizados: 1, impedimento: null })
    expect(vi.getTimerCount()).toBe(0)
  })

  it('continuidade bloqueada: não insiste', async () => {
    vi.useFakeTimers()
    const executar = vi.fn().mockResolvedValue(resultado('continuidade'))
    agendarAtualizacaoBtg({ executar, atrasoInicialMs: 10, intervaloRetentativaMs: 100 })
    await vi.advanceTimersByTimeAsync(10_000)
    expect(executar).toHaveBeenCalledTimes(1)
    expect(vi.getTimerCount()).toBe(0)
  })

  it('cancelar (fechamento do app ou restauração) remove o temporizador pendente', async () => {
    vi.useFakeTimers()
    const executar = vi.fn().mockResolvedValue(resultado('ocupado'))
    const cancelar = agendarAtualizacaoBtg({ executar, atrasoInicialMs: 10, intervaloRetentativaMs: 100 })
    await vi.advanceTimersByTimeAsync(10)
    cancelar()
    await vi.advanceTimersByTimeAsync(10_000)
    expect(executar).toHaveBeenCalledTimes(1)
    expect(vi.getTimerCount()).toBe(0)
  })
})
