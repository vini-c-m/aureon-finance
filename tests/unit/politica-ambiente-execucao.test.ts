import { describe, expect, it } from 'vitest'
import path from 'node:path'
import { areaDescartavel, avaliarAmbienteDeExecucao, FRASE_AUTORIZACAO_OCR, mensagemDeRecusaAmbiente, NOME_MARCADOR_DESCARTAVEL, ocrPermitido, type EntradaAmbiente } from '../../app/application/politica-ambiente-execucao.js'

/**
 * Contrato de ambiente de execução (produção × desenvolvimento/teste). Puro: caminhos FICTÍCIOS, nenhum arquivo, perfil, banco ou executável real é aberto.
 */
const TMP = 'C:\\Fict\\Temp'
const APPDATA = 'C:\\Fict\\Users\\alguem\\AppData\\Roaming'
const LOCAL = 'C:\\Fict\\Users\\alguem\\AppData\\Local'
const PERFIL_INSTALADO = path.join(APPDATA, 'aureon-finance-portfolio')

const descartavel = (): EntradaAmbiente => ({
  empacotado: false, modoTeste: true, userData: path.join(TMP, 'lab', 'perfil'), appData: APPDATA, tmp: TMP, existe: () => false,
  env: {
    AUREON_TEST_MODE: 'true', AUREON_DISPOSABLE_DB_PATH: path.join(TMP, 'lab', 'a.db'), APPDATA: path.join(TMP, 'lab', 'roaming'), LOCALAPPDATA: path.join(TMP, 'lab', 'local'),
    AUREON_SEM_CONFIG_PROJETO: 'true', AUREON_REFERENCIAS_LOCAIS: path.join(TMP, 'lab', 'refs-inexistentes.json')
  }
})
const com = (extra: Partial<EntradaAmbiente> & { env?: Record<string, string | undefined> }): EntradaAmbiente => { const b = descartavel(); return { ...b, ...extra, env: { ...b.env, ...(extra.env ?? {}) } } }
const codigo = (e: EntradaAmbiente) => { const d = avaliarAmbienteDeExecucao(e); return d.permitido ? 'ok' : d.codigo }

describe('produção legítima (aplicativo instalado) não é bloqueada', () => {
  it('empacotado, sem modo de teste, com o perfil instalado: permitido, qualquer que seja o ambiente herdado', () => {
    const d = avaliarAmbienteDeExecucao({ empacotado: true, modoTeste: false, userData: PERFIL_INSTALADO, appData: APPDATA, tmp: TMP, existe: () => false, env: { APPDATA, LOCALAPPDATA: LOCAL } })
    expect(d).toEqual({ permitido: true, contrato: 'producao' })
  })
  it('a identidade vem de `empacotado`, não de variáveis: variáveis de desenvolvimento herdadas não rebaixam nem elevam o contrato', () => {
    const base = { userData: PERFIL_INSTALADO, appData: APPDATA, tmp: TMP, existe: () => false }
    expect(avaliarAmbienteDeExecucao({ ...base, empacotado: true, modoTeste: false, env: { AUREON_SEM_CONFIG_PROJETO: 'true', AUREON_DISPOSABLE_DB_PATH: 'x' } }).permitido).toBe(true)
    // o mesmo ambiente em código NÃO empacotado continua recusado
    expect(codigo({ ...base, empacotado: false, modoTeste: false, env: { AUREON_SEM_CONFIG_PROJETO: 'true' } })).toBe('desenvolvimento-sem-modo-teste')
  })
})

describe('desenvolvimento sem isolamento é recusado (BX-01: npm run dev, electron .)', () => {
  it('código não empacotado sem modo de teste: recusado, com o perfil instalado como userData', () => {
    expect(codigo({ empacotado: false, modoTeste: false, userData: PERFIL_INSTALADO, appData: APPDATA, tmp: TMP, existe: () => false, env: { APPDATA, LOCALAPPDATA: LOCAL } })).toBe('desenvolvimento-sem-modo-teste')
  })
  it('a mensagem explica o que foi recusado e como seguir, sem expor conteúdo', () => {
    const d = avaliarAmbienteDeExecucao({ empacotado: false, modoTeste: false, userData: PERFIL_INSTALADO, appData: APPDATA, tmp: TMP, existe: () => false, env: {} })
    if (d.permitido) throw new Error('esperava recusa')
    const m = mensagemDeRecusaAmbiente(d)
    expect(m).toMatch(/Inicialização recusada por segurança/)
    expect(m).toMatch(/Nada foi aberto, lido ou alterado/)
    expect(m).toMatch(/apenas pelo aplicativo instalado/)
  })
})

describe('modo de teste exige área descartável explícita', () => {
  it('banco, perfil, APPDATA e LOCALAPPDATA descartáveis e sem referências privadas: aceito', () => {
    expect(avaliarAmbienteDeExecucao(descartavel())).toEqual({ permitido: true, contrato: 'teste-isolado' })
  })
  it('sem banco explícito; banco fora da área descartável', () => {
    expect(codigo(com({ env: { AUREON_DISPOSABLE_DB_PATH: undefined } }))).toBe('banco-descartavel-ausente')
    expect(codigo(com({ env: { AUREON_DISPOSABLE_DB_PATH: 'D:\\Dados\\aureon.db' } }))).toBe('banco-fora-de-area-descartavel')
  })
  it('banco ou userData dentro do perfil instalado (inclusive com marcador na pasta): recusado como perfil-instalado', () => {
    expect(codigo(com({ env: { AUREON_DISPOSABLE_DB_PATH: path.join(PERFIL_INSTALADO, 'aureon.db') } }))).toBe('perfil-instalado')
    expect(codigo(com({ userData: PERFIL_INSTALADO }))).toBe('perfil-instalado')
    expect(codigo(com({ userData: PERFIL_INSTALADO, existe: (c) => c.endsWith(NOME_MARCADOR_DESCARTAVEL) }))).toBe('perfil-instalado')
    // também pelo APPDATA do ambiente (diferente do informado pelo Electron)
    expect(codigo(com({ env: { AUREON_DISPOSABLE_DB_PATH: path.join('E:\\Outro\\Roaming', 'aureon-finance-portfolio', 'aureon.db'), APPDATA: 'E:\\Outro\\Roaming' } }))).toBe('perfil-instalado')
  })
  it('diretórios de backup são recusados mesmo sob área descartável', () => {
    expect(codigo(com({ userData: path.join(TMP, 'Backups', 'perfil') }))).toBe('diretorio-de-backups')
    expect(codigo(com({ env: { AUREON_DISPOSABLE_DB_PATH: path.join(TMP, 'backups-base', 'a.db') } }))).toBe('diretorio-de-backups')
  })
  it('APPDATA/LOCALAPPDATA herdados do ambiente real (ou ausentes) são recusados antes de qualquer segredo ser lido', () => {
    expect(codigo(com({ env: { LOCALAPPDATA: LOCAL } }))).toBe('localappdata-fora-de-area-descartavel')
    expect(codigo(com({ env: { APPDATA } }))).toBe('appdata-fora-de-area-descartavel')
    expect(codigo(com({ env: { LOCALAPPDATA: undefined } }))).toBe('localappdata-fora-de-area-descartavel')
  })
  it('referências privadas do projeto ou da máquina: recusadas; sem desativação silenciosa', () => {
    expect(codigo(com({ env: { AUREON_SEM_CONFIG_PROJETO: undefined } }))).toBe('referencias-privadas-ativas')
    expect(codigo(com({ env: { AUREON_SEM_CONFIG_PROJETO: 'false' } }))).toBe('referencias-privadas-ativas')
    expect(codigo(com({ env: { AUREON_REFERENCIAS_LOCAIS: 'D:\\privado\\refs.json' } }))).toBe('referencias-privadas-ativas')
  })
  it('nenhuma variável de ambiente neutraliza a proteção (tentativas de contornar continuam recusadas)', () => {
    for (const extra of [{ AUREON_PERMITIR_PERFIL_REAL: 'true' }, { AUREON_DESATIVAR_PROTECAO: '1' }, { AUREON_E2E_ISOLAMENTO: 'comprovado' }]) {
      expect(codigo({ empacotado: false, modoTeste: true, userData: PERFIL_INSTALADO, appData: APPDATA, tmp: TMP, existe: () => false, env: { ...extra, AUREON_DISPOSABLE_DB_PATH: path.join(PERFIL_INSTALADO, 'aureon.db'), LOCALAPPDATA: LOCAL, APPDATA } })).not.toBe('ok')
    }
    // AUREON_TEST_MODE=false em código não empacotado nunca abre o perfil real: cai na recusa de desenvolvimento
    expect(codigo({ empacotado: false, modoTeste: false, userData: PERFIL_INSTALADO, appData: APPDATA, tmp: TMP, existe: () => false, env: { AUREON_TEST_MODE: 'false', AUREON_PERMITIR_PERFIL_REAL: 'true' } })).toBe('desenvolvimento-sem-modo-teste')
  })
  it('o marcador explícito torna descartável uma pasta fora do temporário (laboratório de QA), mas só ele', () => {
    const lab = 'D:\\Aureon-QA\\lab'
    const existe = (c: string) => c === path.join(lab, NOME_MARCADOR_DESCARTAVEL)
    expect(areaDescartavel(path.join(lab, 'perfil'), { tmp: TMP, existe })).toBe(true)
    expect(areaDescartavel('D:\\Aureon-QA\\outro\\perfil', { tmp: TMP, existe })).toBe(false)
    const e = com({ userData: path.join(lab, 'perfil'), existe, env: { AUREON_DISPOSABLE_DB_PATH: path.join(lab, 'a.db'), APPDATA: path.join(lab, 'r'), LOCALAPPDATA: path.join(lab, 'l'), AUREON_REFERENCIAS_LOCAIS: undefined } })
    expect(avaliarAmbienteDeExecucao(e).permitido).toBe(true)
  })
  it('aplicativo empacotado em modo de teste (laboratório do pacote) segue o contrato de área descartável, sem exigir a regra de referências', () => {
    const e = com({ empacotado: true, env: { AUREON_SEM_CONFIG_PROJETO: undefined } })
    expect(avaliarAmbienteDeExecucao(e).permitido).toBe(true)
    expect(codigo(com({ empacotado: true, userData: PERFIL_INSTALADO }))).toBe('perfil-instalado')
  })
})

describe('OCR em desenvolvimento/teste exige autorização explícita do operador', () => {
  it('matriz', () => {
    expect(ocrPermitido({ empacotado: true, modoTeste: false, env: {} })).toBe(true) // aplicativo instalado: fluxo normal (aviso e confirmação)
    expect(ocrPermitido({ empacotado: false, modoTeste: true, env: {} })).toBe(false)
    expect(ocrPermitido({ empacotado: true, modoTeste: true, env: {} })).toBe(false)
    expect(ocrPermitido({ empacotado: false, modoTeste: true, env: { AUREON_AUTORIZACAO_OCR: 'sim' } })).toBe(false)
    expect(ocrPermitido({ empacotado: false, modoTeste: true, env: { AUREON_AUTORIZACAO_OCR: FRASE_AUTORIZACAO_OCR } })).toBe(true)
    expect(ocrPermitido({ empacotado: false, modoTeste: false, env: { AUREON_AUTORIZACAO_OCR: FRASE_AUTORIZACAO_OCR } })).toBe(false)
  })
})
