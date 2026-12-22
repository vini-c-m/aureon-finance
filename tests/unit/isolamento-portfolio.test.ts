import { describe, expect, it } from 'vitest'
import fs from 'node:fs'
import path from 'node:path'
import { NOME_APP_ESPERADO, verificarIdentidadeAppAntesDeAbrir } from '../../app/persistence/db-path.js'
import { PASTA_SEGREDOS_DESENVOLVIMENTO, PASTA_SEGREDOS_PRODUCAO, pastaSegredos } from '../../app/secrets/caminhos-segredos.js'

/**
 * Isolamento da edição de portfólio: este repositório usa uma identidade própria (nome do app, pasta de dados,
 * pasta de segredos, appId). Estes testes garantem que nenhum caminho do código aponta para a identidade usada
 * por outra instalação do Aureon Finance na mesma máquina — nem para o banco, nem para os backups, nem para as credenciais.
 */
const RAIZ = process.cwd()
const PASTAS_VARRIDAS = ['app', 'scripts', 'instalador']
const EXTENSOES = /\.(ts|tsx|mjs|cjs|js|json|nsh|nsi)$/

// Identidades que NÃO podem aparecer: o mesmo nome sem o sufixo "-portfolio"/"Portfolio".
const IDENTIDADES_PROIBIDAS: Array<{ nome: string; regex: RegExp }> = [
  { nome: 'nome do app sem sufixo', regex: /aureon-finance(?!-portfolio)(?=['"`\\/\s]|$)/ },
  { nome: 'pasta de segredos sem sufixo', regex: /AureonFinance(?!Portfolio)(?=Dev\b|['"`\\/\s]|$)/ },
  { nome: 'appId sem sufixo', regex: /com\.aureon\.finance(?!\.portfolio)(?=['"`\s]|$)/ }
]

function arquivos(dir: string, acc: string[] = []): string[] {
  if (!fs.existsSync(dir)) return acc
  for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
    if (e.name === 'node_modules') continue
    const p = path.join(dir, e.name)
    if (e.isDirectory()) arquivos(p, acc)
    else if (EXTENSOES.test(e.name)) acc.push(p)
  }
  return acc
}

describe('identidade própria da edição de portfólio', () => {
  it('o nome esperado, a pasta de segredos e o appId carregam o sufixo "portfolio"', () => {
    const pkg = JSON.parse(fs.readFileSync(path.join(RAIZ, 'package.json'), 'utf8'))
    expect(NOME_APP_ESPERADO).toBe('aureon-finance-portfolio')
    expect(pkg.name).toBe(NOME_APP_ESPERADO)
    expect(PASTA_SEGREDOS_PRODUCAO).toBe('AureonFinancePortfolio')
    expect(PASTA_SEGREDOS_DESENVOLVIMENTO).toBe('AureonFinancePortfolioDev')
    expect(pkg.build.appId).toBe('com.aureon.finance.portfolio')
  })

  it('as pastas de segredos resolvem para a identidade própria, nunca para a de outra instalação', () => {
    const env = { LOCALAPPDATA: 'C:\\Users\\alguem\\AppData\\Local' } as NodeJS.ProcessEnv
    const producao = pastaSegredos(env, 'producao')!.replace(/\\/g, '/')
    const dev = pastaSegredos(env, 'desenvolvimento')!.replace(/\\/g, '/')
    expect(producao).toContain('/AureonFinancePortfolio/')
    expect(dev).toContain('/AureonFinancePortfolioDev/')
    expect(producao).not.toMatch(/\/AureonFinance\//)
    expect(dev).not.toMatch(/\/AureonFinanceDev\//)
  })

  it('recusa abrir um diretório de dados que não seja o da própria identidade (inclusive o de outra instalação)', () => {
    const appData = 'C:\\Users\\alguem\\AppData\\Roaming'
    expect(() => verificarIdentidadeAppAntesDeAbrir({ appName: NOME_APP_ESPERADO, userDataDir: path.join(appData, NOME_APP_ESPERADO), appDataDir: appData })).not.toThrow()
    expect(() => verificarIdentidadeAppAntesDeAbrir({ appName: 'aureon-finance', userDataDir: path.join(appData, 'aureon-finance'), appDataDir: appData })).toThrow()
    expect(() => verificarIdentidadeAppAntesDeAbrir({ appName: NOME_APP_ESPERADO, userDataDir: path.join(appData, 'aureon-finance'), appDataDir: appData })).toThrow()
    expect(() => verificarIdentidadeAppAntesDeAbrir({ appName: NOME_APP_ESPERADO, userDataDir: path.join(appData, 'aureon-finance.ARQUIVADO'), appDataDir: appData })).toThrow()
  })

  it('nenhum arquivo de código, script ou instalador referencia a identidade de outra instalação', () => {
    const achados: string[] = []
    for (const pasta of PASTAS_VARRIDAS) {
      for (const arq of arquivos(path.join(RAIZ, pasta))) {
        if (arq.endsWith('isolamento-portfolio.test.ts')) continue
        const linhas = fs.readFileSync(arq, 'latin1').split(/\r?\n/)
        linhas.forEach((l, i) => {
          for (const { nome, regex } of IDENTIDADES_PROIBIDAS) if (regex.test(l)) achados.push(`${path.relative(RAIZ, arq).replace(/\\/g, '/')}:${i + 1} (${nome})`)
        })
      }
    }
    expect(achados).toEqual([])
  })

  it('não há banco, backup nem credencial dentro do repositório', () => {
    const proibidos = /\.(db|sqlite|sqlite3|aureonpack|aureonchave|dpapi|pfx|pem|key)$/i
    const achados: string[] = []
    const varre = (dir: string) => {
      for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
        if (['node_modules', 'dist-electron', 'test-results', '.git'].includes(e.name)) continue
        const p = path.join(dir, e.name)
        if (e.isDirectory()) varre(p)
        else if (proibidos.test(e.name)) achados.push(path.relative(RAIZ, p).replace(/\\/g, '/'))
      }
    }
    varre(RAIZ)
    expect(achados).toEqual([])
  })
})
