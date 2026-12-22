import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { mkdirSync, mkdtempSync, rmSync, utimesSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { estaSob, lerDoAsar, prepararLancamento, RecusaDeIsolamento, validarExecutavelEmpacotado } from '../helpers/isolamento-e2e.js'
import { FRASE_AUTORIZACAO_CORPUS, NOME_MARCADOR_DESCARTAVEL } from '../../app/application/politica-ambiente-execucao.js'

/**
 * Barreiras de isolamento e de seleção de executável dos E2E. Verificações SEGURAS: só comparam caminhos (strings) e leem arquivos que o próprio teste cria em
 * uma pasta temporária — nenhum dado, perfil, credencial ou executável real é aberto ou iniciado.
 */
let raiz: string
beforeEach(() => { raiz = mkdtempSync(path.join(tmpdir(), 'aureon-teste-isolamento-')) })
afterEach(() => { rmSync(raiz, { recursive: true, force: true }) })

const REAL_LOCAL = 'C:\\Users\\alguem\\AppData\\Local'
const REAL_ROAMING = 'C:\\Users\\alguem\\AppData\\Roaming'
const contexto = (extra = {}) => ({ tmp: raiz, criarArea: (nome: string) => { const p = path.join(raiz, `area-${nome}`); mkdirSync(p, { recursive: true }); return p }, ...extra })
const seguras = () => ({ args: ['main.js', `--user-data-dir=${path.join(raiz, 'perfil')}`], env: { AUREON_TEST_MODE: 'true', AUREON_DISPOSABLE_DB_PATH: path.join(raiz, 'a.db'), LOCALAPPDATA: REAL_LOCAL, APPDATA: REAL_ROAMING } as Record<string, string | undefined> })

/** Monta um `.asar` mínimo (pickle do cabeçalho + dados) com os arquivos informados. */
function montarAsar(arquivo: string, conteudos: Record<string, string>) {
  let offset = 0
  const arvore: { files: Record<string, unknown> } = { files: {} }
  const blocos: Buffer[] = []
  for (const [caminho, texto] of Object.entries(conteudos)) {
    const dados = Buffer.from(texto)
    let no = arvore
    const partes = caminho.split('/')
    for (const parte of partes.slice(0, -1)) no = (no.files[parte] ??= { files: {} }) as typeof arvore
    no.files[partes.at(-1)!] = { size: dados.length, offset: String(offset) }
    offset += dados.length
    blocos.push(dados)
  }
  const json = Buffer.from(JSON.stringify(arvore))
  const alinhado = Math.ceil(json.length / 4) * 4
  const cab = Buffer.alloc(16 + alinhado)
  cab.writeUInt32LE(4, 0)
  cab.writeUInt32LE(8 + alinhado, 4)
  cab.writeUInt32LE(4 + alinhado, 8)
  cab.writeUInt32LE(json.length, 12)
  json.copy(cab, 16)
  writeFileSync(arquivo, Buffer.concat([cab, ...blocos]))
}

describe('estaSob', () => {
  it('compara por caminho absoluto, sem confundir prefixos parecidos', () => {
    expect(estaSob(path.join(raiz, 'x', 'y'), raiz)).toBe(true)
    expect(estaSob(raiz + '-outro', raiz)).toBe(false)
    expect(estaSob(REAL_LOCAL, raiz)).toBe(false)
  })
})

describe('prepararLancamento — isolamento obrigatório', () => {
  it('lançamento seguro: perfil/banco sob o temporário; APPDATA/LOCALAPPDATA reais trocados por áreas descartáveis; referências privadas desligadas', () => {
    const r = prepararLancamento(seguras(), contexto())
    const env = r.env!
    expect(estaSob(env['LOCALAPPDATA']!, raiz)).toBe(true)
    expect(estaSob(env['APPDATA']!, raiz)).toBe(true)
    expect(estaSob(env['AUREON_REFERENCIAS_LOCAIS']!, raiz)).toBe(true)
    expect(env['AUREON_SEM_CONFIG_PROJETO']).toBe('true')
    expect(env['AUREON_E2E_ISOLAMENTO']).toBe('comprovado')
    expect(env['ELECTRON_RUN_AS_NODE']).toBeUndefined()
    expect(JSON.stringify(env)).not.toContain('alguem') // nada do ambiente real herdado
  })

  it('não altera as opções recebidas', () => {
    const entrada = seguras()
    const copia = JSON.stringify(entrada)
    prepararLancamento(entrada, contexto())
    expect(JSON.stringify(entrada)).toBe(copia)
  })

  it('sem --user-data-dir (o padrão do app seria o perfil instalado): injeta um perfil descartável ao lado do banco; sem banco, recusa', () => {
    const o = seguras(); o.args = ['main.js']
    const r = prepararLancamento(o, contexto())
    const arg = r.args!.find((x) => x.startsWith('--user-data-dir='))!
    expect(estaSob(arg.slice('--user-data-dir='.length), raiz)).toBe(true)
    expect(prepararLancamento(o, contexto()).args).toEqual(r.args) // estável entre reinícios
    delete o.env.AUREON_DISPOSABLE_DB_PATH; delete o.env.AUREON_TEST_MODE
    expect(() => prepararLancamento(o, contexto())).toThrow(RecusaDeIsolamento)
  })

  it('recusa --user-data-dir apontando para o perfil real instalado', () => {
    const o = seguras(); o.args = ['main.js', `--user-data-dir=${path.join(REAL_ROAMING, 'aureon-finance-portfolio')}`]
    expect(() => prepararLancamento(o, contexto())).toThrow(/fora de área descartável/)
  })

  it('recusa banco fora do temporário e modo de teste sem banco explícito', () => {
    const real = seguras(); real.env.AUREON_DISPOSABLE_DB_PATH = path.join(REAL_ROAMING, 'aureon-finance-portfolio', 'aureon.db')
    expect(() => prepararLancamento(real, contexto())).toThrow(/AUREON_DISPOSABLE_DB_PATH fora/)
    const sem = seguras(); delete sem.env.AUREON_DISPOSABLE_DB_PATH
    expect(() => prepararLancamento(sem, contexto())).toThrow(/sem AUREON_DISPOSABLE_DB_PATH/)
  })

  it('referências locais privadas apontadas para fora do temporário são trocadas; sob o temporário são respeitadas', () => {
    const fora = seguras(); fora.env.AUREON_REFERENCIAS_LOCAIS = path.join(REAL_LOCAL, 'privado.json')
    expect(estaSob(prepararLancamento(fora, contexto()).env!['AUREON_REFERENCIAS_LOCAIS']!, raiz)).toBe(true)
    const dentro = seguras(); const arq = path.join(raiz, 'refs.json'); dentro.env.AUREON_REFERENCIAS_LOCAIS = arq
    expect(prepararLancamento(dentro, contexto()).env!['AUREON_REFERENCIAS_LOCAIS']).toBe(arq)
  })

  it('LOCALAPPDATA/APPDATA ausentes também recebem área descartável; nome em outra caixa é normalizado', () => {
    const o = seguras(); delete o.env.LOCALAPPDATA; delete o.env.APPDATA; o.env['LocalAppData'] = REAL_LOCAL
    const env = prepararLancamento(o, contexto()).env!
    expect(estaSob(env['LOCALAPPDATA']!, raiz)).toBe(true)
    expect(estaSob(env['APPDATA']!, raiz)).toBe(true)
    expect(Object.keys(env).filter((k) => k.toLowerCase() === 'localappdata')).toEqual(['LOCALAPPDATA'])
  })

  it('valores sob o temporário informados pela spec são preservados', () => {
    const o = seguras(); const mine = path.join(raiz, 'meu-local'); o.env.LOCALAPPDATA = mine
    expect(prepararLancamento(o, contexto()).env!['LOCALAPPDATA']).toBe(mine)
  })
})

describe('validarExecutavelEmpacotado — sem fallback, sem pacote obsoleto', () => {
  const montarProjeto = (mainAtual: string, versao = '1.0.0') => {
    const proj = path.join(raiz, 'proj'); mkdirSync(path.join(proj, 'dist-electron', 'main'), { recursive: true })
    writeFileSync(path.join(proj, 'dist-electron', 'main', 'index.js'), mainAtual)
    writeFileSync(path.join(proj, 'package.json'), JSON.stringify({ version: versao }))
    return proj
  }
  const montarPacote = (nome: string, main: string, versao = '1.0.0') => {
    const dir = path.join(raiz, nome); mkdirSync(path.join(dir, 'resources'), { recursive: true })
    writeFileSync(path.join(dir, 'Aureon Finance.exe'), 'arquivo-de-teste-nao-executavel')
    montarAsar(path.join(dir, 'resources', 'app.asar'), { 'dist-electron/main/index.js': main, 'package.json': JSON.stringify({ version: versao }) })
    return path.join(dir, 'Aureon Finance.exe')
  }

  it('lerDoAsar lê arquivos aninhados e devolve null para ausentes', () => {
    montarAsar(path.join(raiz, 'a.asar'), { 'dist-electron/main/index.js': 'ABC', 'package.json': '{}' })
    expect(lerDoAsar(path.join(raiz, 'a.asar'), 'dist-electron/main/index.js')?.toString()).toBe('ABC')
    expect(lerDoAsar(path.join(raiz, 'a.asar'), 'nao/existe.js')).toBeNull()
  })

  it('sem identificação explícita: recusa (não existe caminho padrão)', () => {
    expect(() => validarExecutavelEmpacotado(undefined, contexto())).toThrow(/AUREON_PACKAGED_EXE/)
    expect(() => validarExecutavelEmpacotado('  ', contexto())).toThrow(RecusaDeIsolamento)
  })

  it('pacote com o MESMO código e versão do build atual é aceito', () => {
    const proj = montarProjeto('codigo-atual')
    const exe = montarPacote('novo', 'codigo-atual')
    expect(validarExecutavelEmpacotado(exe, contexto({ raizProjeto: proj }))).toBe(path.resolve(exe))
  })

  it('pacote obsoleto (código diferente) é recusado com mensagem clara', () => {
    const proj = montarProjeto('codigo-atual')
    const exe = montarPacote('velho', 'codigo-de-27-10-sem-aviso-ocr')
    expect(() => validarExecutavelEmpacotado(exe, contexto({ raizProjeto: proj }))).toThrow(/OBSOLETO/)
  })

  it('versão diferente, executável inexistente, pacote sem asar e build atual ausente são recusados', () => {
    const proj = montarProjeto('x', '1.0.0')
    expect(() => validarExecutavelEmpacotado(montarPacote('v2', 'x', '2.0.0'), contexto({ raizProjeto: proj }))).toThrow(/versão do pacote/)
    expect(() => validarExecutavelEmpacotado(path.join(raiz, 'nada.exe'), contexto({ raizProjeto: proj }))).toThrow(/inexistente/)
    const semAsar = path.join(raiz, 'sem'); mkdirSync(semAsar); writeFileSync(path.join(semAsar, 'a.exe'), '')
    expect(() => validarExecutavelEmpacotado(path.join(semAsar, 'a.exe'), contexto({ raizProjeto: proj }))).toThrow(/app\.asar/)
    const exe = montarPacote('p', 'x')
    expect(() => validarExecutavelEmpacotado(exe, contexto({ raizProjeto: path.join(raiz, 'vazio') }))).toThrow(/build atual ausente/)
  })

  it('prepararLancamento aplica a validação de executável: pacote obsoleto nunca chega ao Playwright', () => {
    const proj = montarProjeto('codigo-atual')
    const exe = montarPacote('velho2', 'outro-codigo')
    const o = { ...seguras(), executablePath: exe }
    expect(() => prepararLancamento(o, contexto({ raizProjeto: proj }))).toThrow(/OBSOLETO/)
  })
})

describe('prepararLancamento — formas de contorno do switch, autorizações e marcador', () => {
  it('--user-data-dir em outra caixa é validado como o canônico; forma de dois tokens e duplicatas são recusadas', () => {
    const maiusculo = seguras(); maiusculo.args = ['main.js', `--User-Data-Dir=${path.join(raiz, 'p')}`]
    expect(prepararLancamento(maiusculo, contexto()).args!.filter((a) => /^--user-data-dir/i.test(a))).toHaveLength(1)
    const foraMaiusculo = seguras(); foraMaiusculo.args = ['main.js', `--USER-DATA-DIR=${path.join(REAL_ROAMING, 'aureon-finance-portfolio')}`]
    expect(() => prepararLancamento(foraMaiusculo, contexto())).toThrow(/fora de área descartável/)
    const doisTokens = seguras(); doisTokens.args = ['main.js', '--user-data-dir', path.join(raiz, 'p')]
    expect(() => prepararLancamento(doisTokens, contexto())).toThrow(/forma não canônica/)
    const duplicado = seguras(); duplicado.args = ['main.js', `--user-data-dir=${path.join(raiz, 'a')}`, `--user-data-dir=${path.join(REAL_ROAMING, 'aureon-finance-portfolio')}`]
    expect(() => prepararLancamento(duplicado, contexto())).toThrow(/ambíguo/)
  })

  it('autorizações do operador (OCR/corpus) herdadas do shell NÃO chegam ao aplicativo no runner sintético', () => {
    const o = seguras(); o.env.AUREON_AUTORIZACAO_OCR = 'autorizo-ocr-em-teste'; o.env.AUREON_AUTORIZACAO_CORPUS = FRASE_AUTORIZACAO_CORPUS
    const env = prepararLancamento(o, contexto()).env!
    expect(env['AUREON_AUTORIZACAO_OCR']).toBeUndefined()
    expect(env['AUREON_AUTORIZACAO_CORPUS']).toBeUndefined()
  })

  it('runner de corpus autorizado: mantém as autorizações, mas só com a frase do operador', () => {
    const ok = seguras(); ok.env.AUREON_AUTORIZACAO_OCR = 'autorizo-ocr-em-teste'; ok.env.AUREON_AUTORIZACAO_CORPUS = FRASE_AUTORIZACAO_CORPUS
    expect(prepararLancamento(ok, contexto({ corpusAutorizado: true })).env!['AUREON_AUTORIZACAO_OCR']).toBe('autorizo-ocr-em-teste')
    expect(() => prepararLancamento(seguras(), contexto({ corpusAutorizado: true }))).toThrow(/sem a frase de autorização/)
  })

  it('pasta com o marcador explícito do operador é área descartável; o perfil instalado nunca é', () => {
    const lab = path.join(raiz, 'lab'); mkdirSync(lab, { recursive: true }); writeFileSync(path.join(lab, NOME_MARCADOR_DESCARTAVEL), '')
    const o = seguras(); o.args = ['main.js', `--user-data-dir=${path.join(lab, 'perfil')}`]; o.env.AUREON_DISPOSABLE_DB_PATH = path.join(lab, 'a.db')
    expect(() => prepararLancamento(o, contexto({ tmp: path.join(raiz, 'outro-tmp') }))).not.toThrow()
    const real = seguras(); real.args = ['main.js', `--user-data-dir=${path.join(REAL_ROAMING, 'aureon-finance-portfolio')}`]
    expect(() => prepararLancamento(real, contexto({ tmp: path.join(raiz, 'outro-tmp') }))).toThrow(RecusaDeIsolamento)
  })

  it('pacote: um único arquivo de dist-electron diferente (ex.: renderer) basta para recusar; build local defasado em relação ao código-fonte também', () => {
    const proj = path.join(raiz, 'proj2'); mkdirSync(path.join(proj, 'dist-electron', 'main'), { recursive: true }); mkdirSync(path.join(proj, 'dist-electron', 'renderer'), { recursive: true })
    writeFileSync(path.join(proj, 'dist-electron', 'main', 'index.js'), 'main'); writeFileSync(path.join(proj, 'dist-electron', 'renderer', 'a.js'), 'renderer-atual')
    writeFileSync(path.join(proj, 'package.json'), JSON.stringify({ version: '1.0.0' }))
    const dir = path.join(raiz, 'pk'); mkdirSync(path.join(dir, 'resources'), { recursive: true }); writeFileSync(path.join(dir, 'a.exe'), 'x')
    montarAsar(path.join(dir, 'resources', 'app.asar'), { 'dist-electron/main/index.js': 'main', 'dist-electron/renderer/a.js': 'renderer-VELHO', 'package.json': JSON.stringify({ version: '1.0.0' }) })
    expect(() => validarExecutavelEmpacotado(path.join(dir, 'a.exe'), contexto({ raizProjeto: proj }))).toThrow(/OBSOLETO/)
    // build local mais antigo que a fonte
    mkdirSync(path.join(proj, 'app'), { recursive: true }); writeFileSync(path.join(proj, 'app', 'fonte.ts'), 'x')
    const futuro = new Date(Date.now() + 60_000); utimesSync(path.join(proj, 'app', 'fonte.ts'), futuro, futuro)
    expect(() => validarExecutavelEmpacotado(path.join(dir, 'a.exe'), contexto({ raizProjeto: proj }))).toThrow(/mais antigo que o código-fonte/)
  })
})
