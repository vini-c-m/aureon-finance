// Entry exclusivo do teste: nunca distribuído no aplicativo.
import { app, BrowserWindow, safeStorage } from 'electron'
import path from 'node:path'
import { readFileSync, existsSync } from 'node:fs'
import { openDatabase, closeDatabase } from '../../app/persistence/database.js'
import { assegurarReferenciaIdentidade, avaliarIdentidadeConta } from '../../app/persistence/repositorio-identidade-conta.js'
import { resolverChaveIdentidadeConta } from '../../app/secrets/chave-identidade-conta.js'
import { rotacionarComCofreEmCopia } from '../../app/application/rotacao-cofre-em-copia.js'
import { criarProcessadorComPromocaoAutomatica } from '../../app/application/processar-documento-completo.js'
import { provarContinuidadeDocumentalEmCopia } from '../../app/application/provar-continuidade-documental-em-copia.js'
import { conferirProvasNoBoot } from '../../app/persistence/continuidade-documental.js'
import { extrairRegistrosSantander } from '../../app/ingestion/santander/extrair.js'
import { processarArquivoComEvidencia } from '../../app/application/processar-documento.js'
import { avaliarVigenciaItau } from '../../app/persistence/repositorio-vigencia-itau.js'
import { chaveDoFato } from '../../app/domain/equivalencia-fatos.js'

const execucao = app.whenReady().then(async () => {
  const destino = process.env['AUREON_DISPOSABLE_DB_PATH']!
  if (process.env['AUREON_TEST_MODE'] !== 'true' || !destino) throw new Error('copia-obrigatoria')
  const banco = openDatabase(destino), dir = path.dirname(destino)
  const cofre = { disponivel: () => safeStorage.isEncryptionAvailable(), selar: (t: string) => safeStorage.encryptString(t), abrir: (b: Buffer) => safeStorage.decryptString(b) }
  try {
    if (!cofre.disponivel()) return { cofreDisponivel: false }
    let antigoPreservado = true
    if (['preparar', 'preparar-documentos'].includes(process.env['AUREON_ETAPA_COFRE'] ?? '')) {
      const antiga = resolverChaveIdentidadeConta({ diretorioDoBanco: dir, cofre, permitirGerar: true })!
      await assegurarReferenciaIdentidade(banco.db, antiga)
      const documentos = process.env['AUREON_ETAPA_COFRE'] === 'preparar-documentos' ? [process.env['AUREON_TEST_ORIGINAL_SANTANDER']!, process.env['AUREON_TEST_ORIGINAL_ITAU']!] : []
      for (const arquivo of documentos) await criarProcessadorComPromocaoAutomatica(banco.db, { chaveIdentidadeConta: antiga })(new Uint8Array(readFileSync(arquivo)), path.basename(arquivo))
      const anterior = readFileSync(path.join(dir, 'identidade-conta.chave'))
      await rotacionarComCofreEmCopia(banco, cofre)
      if (documentos.length) {
        const nova = resolverChaveIdentidadeConta({ diretorioDoBanco: dir, cofre, permitirGerar: false, rotacaoAuditada: true })!
        try { for (const arquivo of documentos) await provarContinuidadeDocumentalEmCopia(banco, new Uint8Array(readFileSync(arquivo)), nova) } finally { nova.fill(0) }
      }
      antigoPreservado = readFileSync(path.join(dir, 'identidade-conta.chave')).equals(anterior)
      antiga.fill(0)
    }
    const nova = resolverChaveIdentidadeConta({ diretorioDoBanco: dir, cofre, permitirGerar: false, rotacaoAuditada: true })
    const aceita = await avaliarIdentidadeConta(banco.db, nova) === 'ok'
    if (aceita) conferirProvasNoBoot(banco.sqlite, nova)
    let documentosConferidos: boolean | undefined
    if (process.env['AUREON_VERIFICAR_DOCUMENTOS'] === 'true' && aceita) {
      const extraido = await extrairRegistrosSantander(new Uint8Array(readFileSync(process.env['AUREON_TEST_ORIGINAL_SANTANDER']!)))
      const lidos = banco.sqlite.prepare(`SELECT re.payload_json FROM entidade_definitiva ed JOIN item_proposto ip ON ip.id=ed.item_proposto_id JOIN registro_extraido re ON re.id=ip.registro_extraido_id JOIN documento_processamento dp ON dp.id=re.processamento_id JOIN extrato_santander_escopo es ON es.documento_fisico_id=dp.documento_fisico_id WHERE es.estado='vigente' AND ed.tipo='transacao'`).all() as { payload_json: string }[]
      const limpar = (r: { dataLancamento: string; descricaoLancamento: string; complemento: string | null; valorNormalizado: number }) => chaveDoFato([r.dataLancamento, r.descricaoLancamento, r.complemento, Math.round(r.valorNormalizado * 100)])
      const igual = JSON.stringify(lidos.map(r => limpar(JSON.parse(r.payload_json))).sort()) === JSON.stringify(extraido.registros.map(limpar).sort())
      const itau = await processarArquivoComEvidencia(new Uint8Array(readFileSync(process.env['AUREON_TEST_ORIGINAL_ITAU']!)), { chaveIdentidadeConta: nova })
      const vigencia = await avaliarVigenciaItau(banco.db)
      const doc = [...vigencia.documentosVigentes][0]
      const registros = doc ? await banco.db.selectFrom('registro_extraido as r').innerJoin('documento_processamento as p', 'p.id', 'r.processamento_id').select(['r.tipo', 'r.payload_json']).where('p.documento_fisico_id', '=', doc).execute() : []
      const faturaIgual = vigencia.documentosVigentes.size === 1 && JSON.stringify(registros.map(r => chaveDoFato([r.tipo, JSON.parse(r.payload_json)])).sort()) === JSON.stringify(itau.capacidades[0]!.registros.map(r => chaveDoFato([r.tipo, r.payload])).sort())
      documentosConferidos = igual && extraido.registros.length === 133 && 'pontosVerificados' in extraido.conferenciaSaldos && extraido.conferenciaSaldos.pontosVerificados === 21 && faturaIgual
    }
    nova?.fill(0)
    const adulterado = Buffer.from(readFileSync(path.join(dir, 'identidade-conta.rotacao.chave')))
    adulterado[adulterado.length - 1] = adulterado[adulterado.length - 1]! ^ 1
    let adulteracaoRecusada = false
    try { cofre.abrir(adulterado) } catch { adulteracaoRecusada = true }
    const ausente = path.join(dir, 'ausente')
    const ausenciaBloqueada = resolverChaveIdentidadeConta({ diretorioDoBanco: ausente, cofre, permitirGerar: true, rotacaoAuditada: true }) === undefined && !existsSync(ausente)
    const movimentacoes = (banco.sqlite.prepare("SELECT COUNT(*) n FROM entidade_definitiva WHERE tipo='transacao'").get() as { n: number }).n
    return { cofreDisponivel: true, decrypt_succeeded: aceita, antigoPreservado, adulteracaoRecusada, ausenciaBloqueada, movimentacoes, ...(documentosConferidos === undefined ? {} : { documentosConferidos }) }
  } finally { await closeDatabase(banco); const janela = new BrowserWindow({ show: false }); await janela.loadURL('about:blank') }
})
Object.assign(globalThis, { relatorioRotacao: execucao })

