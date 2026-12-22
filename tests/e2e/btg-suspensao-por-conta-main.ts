// Preparação exclusiva do E2E: documentos sintéticos, banco isolado e cofre real do SO.
import { app, BrowserWindow, safeStorage } from 'electron'
import path from 'node:path'
import { openDatabase, closeDatabase } from '../../app/persistence/database.js'
import { resolverChaveIdentidadeConta } from '../../app/secrets/chave-identidade-conta.js'
import { rotacionarComCofreEmCopia } from '../../app/application/rotacao-cofre-em-copia.js'
import { provarContinuidadeBtgEmCopia } from '../../app/application/continuidade-btg-em-copia.js'
import { criarProcessadorComPersistencia } from '../../app/application/processar-documento.js'
import { construirBtgSintetico, linhasExtratoContaCorrente, CONTA_SINTETICA_A, CONTA_SINTETICA_B } from '../unit/ingestion/btg/fixtures.js'
import { recalcularCandidatasDeFluxos } from '../../app/application/correspondencias-fluxo.js'
import { construirBancoASintetico } from '../unit/ingestion/banco-a/fixtures.js'
import { buscarItensPropostos } from '../../app/persistence/repositorio-decisao.js'
import { confirmarItem } from '../../app/persistence/repositorio-promocao.js'

const preparar = app.whenReady().then(async () => {
  const destino = process.env['AUREON_DISPOSABLE_DB_PATH']
  if (process.env['AUREON_TEST_MODE'] !== 'true' || !destino) throw new Error('banco-descartavel-obrigatorio')
  const banco = openDatabase(destino), dir = path.dirname(destino)
  const cofre = { disponivel: () => safeStorage.isEncryptionAvailable(), selar: (t: string) => safeStorage.encryptString(t), abrir: (b: Buffer) => safeStorage.decryptString(b) }
  const antiga = resolverChaveIdentidadeConta({ diretorioDoBanco: dir, cofre, permitirGerar: true })!
  let nova: Uint8Array | undefined
  try {
    // A Home só apresenta o painel de fluxo quando há transação confirmada.
    await criarProcessadorComPersistencia(banco.db)(await construirBancoASintetico([['05/05/2026', 'Compra ficticia', 'X', '1', '-5,00', 'Saída']]))
    for (const item of await buscarItensPropostos(banco.db)) await confirmarItem(banco.db, item.itemPropostoId)
    const montar = (conta: typeof CONTA_SINTETICA_A, renda: number, parcial = false, fluxo = 0) => {
      const inicio = parcial ? '2026-05-15' : '2026-05-01', fim = parcial ? '2026-06-15' : '2026-05-31'
      return construirBtgSintetico({ incluirReceita: false, incluirContaCorrente: true,
        linhasContaCorrente: linhasExtratoContaCorrente({ inicio, fim }, 10000, [
          { data: inicio, descricao: 'DIVIDENDOS - À VISTA s/ EMPRESA TESTE ON      NM - TEST3', valor: renda },
          ...(fluxo ? [{ data: inicio, descricao: fluxo < 0 ? 'ENVIO TRANSFERÊNCIA - CONTRAPARTE FICTICIA' : 'RECEBIMENTO TRANSFERÊNCIA - CONTRAPARTE FICTICIA', valor: fluxo }] : [])
        ]), capa: { ...conta, titular: 'Pessoa ficticia', periodoInicio: parcial ? '15/05/26' : '01/05/26', periodoFim: parcial ? '15/06/26' : '31/05/26', emitidoEm: parcial ? '16/06/26 09:00' : '01/06/26 09:00' }
      })
    }
    const a = await montar(CONTA_SINTETICA_A, 10, false, -100), b = await montar(CONTA_SINTETICA_B, 20, false, 100)
    for (const bytes of [a, b]) await criarProcessadorComPersistencia(banco.db, { chaveIdentidadeConta: antiga })(bytes)
    await rotacionarComCofreEmCopia(banco, cofre)
    nova = resolverChaveIdentidadeConta({ diretorioDoBanco: dir, cofre, permitirGerar: false, rotacaoAuditada: true })!
    for (const bytes of [a, b]) await provarContinuidadeBtgEmCopia(banco, bytes, nova)
    const processar = criarProcessadorComPersistencia(banco.db, { chaveIdentidadeConta: nova })
    await processar(await montar({ ...CONTA_SINTETICA_A, conta: 'CT-SINT-990011225' }, 30))
    await recalcularCandidatasDeFluxos(banco.db)
    await processar(await montar(CONTA_SINTETICA_A, 99, true))
    await recalcularCandidatasDeFluxos(banco.db)
    return { preparada: true }
  } finally { antiga.fill(0); nova?.fill(0); await closeDatabase(banco); const w = new BrowserWindow({ show: false }); await w.loadURL('about:blank') }
})
Object.assign(globalThis, { baselineP1: preparar })
