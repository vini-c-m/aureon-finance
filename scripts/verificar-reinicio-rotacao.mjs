// Verificador do checkpoint E2E descartável. Não abre o banco real.
import { readFileSync, realpathSync } from 'node:fs'
import { execFileSync } from 'node:child_process'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { _electron as electron } from '@playwright/test'

// A inicialização do Electron logo após o boot do Windows pode esbarrar em
// contenção de disco/antivírus e exceder o timeout sem que isso indique
// qualquer problema criptográfico. A retentativa cobre só este passo —
// nunca a leitura do cofre/documentos, que roda depois e nunca é repetida.
const TENTATIVAS_INICIALIZACAO = 3
const ESPERA_ENTRE_TENTATIVAS_MS = 3000
const atraso = ms => new Promise(resolve => setTimeout(resolve, ms))

try {
  const manifesto = JSON.parse(readFileSync(path.join(tmpdir(), 'aureon-reinicio-rotacao-manifesto.json'), 'utf8'))
  const temporario = realpathSync(tmpdir()).toLowerCase() + path.sep
  for (const campo of ['banco', 'perfil', 'helper', 'originalSantander', 'originalItau']) {
    if (typeof manifesto[campo] !== 'string' || !realpathSync(manifesto[campo]).toLowerCase().startsWith(temporario)) throw new Error('checkpoint-invalido')
  }
  if (manifesto.formato !== 1 || path.resolve(manifesto.workspace) !== process.cwd() || typeof manifesto.bootAnterior !== 'string') throw new Error('checkpoint-invalido')
  const bootAtual = execFileSync('powershell.exe', ['-NoProfile', '-Command', "(Get-CimInstance Win32_OperatingSystem).LastBootUpTime.ToUniversalTime().ToString('o')"], { encoding: 'utf8', windowsHide: true }).trim()
  const reinicioWindowsConfirmado = Number.isFinite(Date.parse(manifesto.bootAnterior)) && Date.parse(bootAtual) > Date.parse(manifesto.bootAnterior)

  const opcoesLancamento = { timeout: 20000, args: [manifesto.helper, `--user-data-dir=${manifesto.perfil}`], env: {
    ...process.env, AUREON_TEST_MODE: 'true', AUREON_DISPOSABLE_DB_PATH: manifesto.banco,
    AUREON_ETAPA_COFRE: 'ler', AUREON_VERIFICAR_DOCUMENTOS: 'true',
    AUREON_TEST_ORIGINAL_SANTANDER: manifesto.originalSantander, AUREON_TEST_ORIGINAL_ITAU: manifesto.originalItau
  } }
  let app
  for (let tentativa = 1; ; tentativa++) {
    try { app = await electron.launch(opcoesLancamento); break }
    catch (erroInicializacao) {
      if (tentativa >= TENTATIVAS_INICIALIZACAO) throw Object.assign(new Error('falha-inicializacao-electron'), { cause: erroInicializacao })
      console.error(`Falha ao inicializar o Electron (tentativa ${tentativa}/${TENTATIVAS_INICIALIZACAO}); ambiente pode ainda não estar pronto após o boot. Nenhuma leitura do cofre foi tentada. Nova tentativa em ${ESPERA_ENTRE_TENTATIVAS_MS}ms.`)
      await atraso(ESPERA_ENTRE_TENTATIVAS_MS)
    }
  }
  try {
    const resultado = await app.evaluate(async () => await globalThis.relatorioRotacao)
    const cofreAprovado = resultado.decrypt_succeeded === true && resultado.adulteracaoRecusada === true && resultado.ausenciaBloqueada === true
    const documentosConferidos = resultado.documentosConferidos === true
    console.log(JSON.stringify({ reinicioWindowsConfirmado, cofreAprovado, documentosConferidos }))
    process.exitCode = reinicioWindowsConfirmado && cofreAprovado && documentosConferidos ? 0 : 2
  } finally { await app.close() }
} catch (erro) {
  if (erro instanceof Error && erro.message === 'falha-inicializacao-electron') {
    console.error('Não foi possível inicializar o ambiente de verificação (Electron) após múltiplas tentativas. Nenhuma leitura do cofre ou dos documentos foi executada; nenhum segredo foi registrado.')
  } else {
    console.error('Não foi possível validar o checkpoint descartável. Nenhum segredo foi registrado.')
  }
  process.exitCode = 1
}
