/**
 * Barreiras de isolamento e de seleção de executável dos E2E (lógica pura, testada por `tests/unit/e2e-isolamento.test.ts`).
 * Instaladas UMA vez, para todas as specs, por `instalar-guarda.ts` (carregado pelo `playwright.config.ts`, que roda em cada worker): toda chamada a
 * `_electron.launch` passa por `prepararLancamento`. Nenhuma spec precisa lembrar de se isolar — e uma spec que tente apontar para o perfil, o banco ou a
 * pasta de segredos reais é RECUSADA com erro, em vez de apenas documentada como proibida.
 *
 * Contrato:
 *  - `--user-data-dir` e `AUREON_DISPOSABLE_DB_PATH` (quando o app roda em modo de teste) precisam estar sob o diretório temporário do SO: senão o lançamento é recusado;
 *    sem `--user-data-dir` a barreira injeta um perfil descartável ao lado do banco (o padrão do app seria o perfil instalado);
 *  - `APPDATA`, `LOCALAPPDATA` (onde ficam PIN, credenciais DPAPI e chave da base de desenvolvimento) e `TEMP/TMP` herdados do ambiente real são TROCADOS por pastas
 *    descartáveis (isolamento por construção — o ambiente herdado nunca chega ao app);
 *  - as referências locais privadas ficam desligadas (`AUREON_REFERENCIAS_LOCAIS` inexistente, `AUREON_SEM_CONFIG_PROJETO=true`) salvo caminho explícito sob o temporário;
 *  - executável empacotado: só com identificação EXPLÍCITA (variável de ambiente, nunca um caminho padrão) e só se o `main` dentro do seu `app.asar` for idêntico
 *    ao `dist-electron/main/index.js` atual e a versão coincidir com a do `package.json`; qualquer outro é recusado como obsoleto/incompatível. Sem fallback.
 */
import { createHash } from 'node:crypto'
import { existsSync, mkdirSync, mkdtempSync, openSync, readSync, closeSync, readFileSync, readdirSync, realpathSync, statSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { areaDescartavel, FRASE_AUTORIZACAO_CORPUS, NOME_MARCADOR_DESCARTAVEL } from '../../app/application/politica-ambiente-execucao.js'

export class RecusaDeIsolamento extends Error {
  constructor(motivo: string) {
    super(`[isolamento E2E] ${motivo}`)
    this.name = 'RecusaDeIsolamento'
  }
}

export interface OpcoesLancamento {
  args?: string[]
  env?: Record<string, string | undefined>
  executablePath?: string
  [chave: string]: unknown
}

/** Variáveis de AUTORIZAÇÃO do operador: o runner sintético NUNCA as repassa ao aplicativo (só o runner de corpus autorizado, com a frase de corpus). */
export const VARIAVEIS_DE_AUTORIZACAO = ['AUREON_AUTORIZACAO_OCR', 'AUREON_AUTORIZACAO_CORPUS'] as const

export interface ContextoIsolamento {
  /** Runner de corpus autorizado (frase do operador confirmada): preserva as autorizações de OCR. Padrão: sintético. */
  corpusAutorizado?: boolean
  /** Raiz temporária do SO (injetável para teste). */
  tmp?: string
  /** Raiz do repositório (para localizar `dist-electron` e `package.json`). */
  raizProjeto?: string
  /** Pasta onde criar as áreas descartáveis (injetável para teste). */
  criarArea?: (nome: string) => string
}

const normalizar = (p: string): string => path.resolve(p).replace(/[\\/]+$/, '').toLowerCase()

function real(p: string): string {
  try {
    return realpathSync.native(p)
  } catch {
    return p
  }
}

/** `p` está dentro (ou é) `raiz`? Comparação por caminho absoluto, sem seguir nada além do realpath da raiz temporária. */
export function estaSob(p: string, raiz: string): boolean {
  const a = normalizar(p)
  const b = normalizar(raiz)
  return a === b || a.startsWith(b + path.sep)
}

function chaveDe(env: Record<string, string | undefined>, nome: string): string | undefined {
  return Object.keys(env).find((k) => k.toLowerCase() === nome.toLowerCase())
}

function lerEnv(env: Record<string, string | undefined>, nome: string): string | undefined {
  const k = chaveDe(env, nome)
  return k === undefined ? undefined : env[k]
}

function gravarEnv(env: Record<string, string | undefined>, nome: string, valor: string): void {
  const k = chaveDe(env, nome)
  if (k !== undefined && k !== nome) delete env[k]
  env[nome] = valor
}

interface NoAsar { files?: Record<string, NoAsar>; offset?: string; size?: number }

function abrirAsar(asar: string): { fd: number; base: number; raiz: NoAsar } {
  const fd = openSync(asar, 'r')
  const cab = Buffer.alloc(16)
  readSync(fd, cab, 0, 16, 0)
  const tamanhoCabecalhoPickle = cab.readUInt32LE(4)
  const tamanhoJson = cab.readUInt32LE(12)
  const json = Buffer.alloc(tamanhoJson)
  readSync(fd, json, 0, tamanhoJson, 16)
  return { fd, base: 8 + tamanhoCabecalhoPickle, raiz: JSON.parse(json.toString('utf8')) as NoAsar }
}

function lerNo(fd: number, base: number, no: NoAsar): Buffer | null {
  if (no.offset === undefined || no.size === undefined) return null
  const dados = Buffer.alloc(no.size)
  readSync(fd, dados, 0, no.size, base + Number(no.offset))
  return dados
}

/** Lê o conteúdo de um arquivo dentro de um `.asar` (formato: pickle com o cabeçalho JSON seguido dos dados). `null` se não existir. */
export function lerDoAsar(asar: string, interno: string): Buffer | null {
  const { fd, base, raiz } = abrirAsar(asar)
  try {
    let no: NoAsar = raiz
    for (const parte of interno.split('/')) {
      const filhos = no.files
      if (!filhos || !filhos[parte]) return null
      no = filhos[parte]!
    }
    return lerNo(fd, base, no)
  } finally {
    closeSync(fd)
  }
}

/** Todos os arquivos de uma pasta do `.asar`, com o SHA-256 do conteúdo (caminho relativo à pasta, com `/`). */
export function hashesDaPastaDoAsar(asar: string, pasta: string): Map<string, string> {
  const { fd, base, raiz } = abrirAsar(asar)
  try {
    let no: NoAsar = raiz
    for (const parte of pasta.split('/')) { no = no.files?.[parte] ?? {}; if (!no.files) return new Map() }
    const saida = new Map<string, string>()
    const andar = (n: NoAsar, prefixo: string) => {
      for (const [nome, filho] of Object.entries(n.files ?? {})) {
        if (filho.files) andar(filho, `${prefixo}${nome}/`)
        else { const dados = lerNo(fd, base, filho); if (dados) saida.set(`${prefixo}${nome}`, sha256(dados)) }
      }
    }
    andar(no, '')
    return saida
  } finally {
    closeSync(fd)
  }
}

/** Hashes de todos os arquivos de uma pasta do disco (mesma chave relativa). */
function hashesDaPastaLocal(pasta: string): Map<string, string> {
  const saida = new Map<string, string>()
  const andar = (dir: string, prefixo: string) => {
    for (const e of readdirSync(dir, { withFileTypes: true })) {
      if (e.isDirectory()) andar(path.join(dir, e.name), `${prefixo}${e.name}/`)
      else saida.set(`${prefixo}${e.name}`, sha256(readFileSync(path.join(dir, e.name))))
    }
  }
  andar(pasta, '')
  return saida
}

/** Data de modificação mais recente entre os arquivos-fonte do aplicativo (`app/**`), para comprovar que o build local não está defasado. */
function fonteMaisRecente(raizProjeto: string): number {
  let maior = 0
  const andar = (dir: string) => {
    for (const e of readdirSync(dir, { withFileTypes: true })) {
      const c = path.join(dir, e.name)
      if (e.isDirectory()) { if (e.name !== 'node_modules') andar(c) }
      else if (/\.(tsx?|css|html|json|png|svg|ico|woff2?)$/i.test(e.name) && !/\.test\.tsx?$/.test(e.name)) maior = Math.max(maior, statSync(c).mtimeMs)
    }
  }
  const app = path.join(raizProjeto, 'app')
  if (existsSync(app)) andar(app)
  return maior
}

const sha256 = (b: Buffer): string => createHash('sha256').update(b).digest('hex')

/**
 * Executável empacotado só é aceito se for o MESMO código do build atual. Lê o `main` e o `package.json` dentro do `app.asar` do pacote e compara com
 * `dist-electron/main/index.js` e com o `package.json` do repositório. Um pacote antigo (sem as proteções atuais) falha aqui, com mensagem clara.
 */
export function validarExecutavelEmpacotado(exe: string | undefined, contexto: ContextoIsolamento = {}): string {
  if (!exe || !exe.trim()) throw new RecusaDeIsolamento('executável empacotado não informado: defina a variável AUREON_PACKAGED_EXE (não existe caminho padrão nem fallback para pacotes antigos)')
  const raizProjeto = contexto.raizProjeto ?? process.cwd()
  const caminho = path.resolve(exe)
  if (!existsSync(caminho)) throw new RecusaDeIsolamento(`executável empacotado inexistente: ${caminho}`)
  const asar = path.join(path.dirname(caminho), 'resources', 'app.asar')
  if (!existsSync(asar)) throw new RecusaDeIsolamento(`pacote sem resources/app.asar (não foi possível comprovar a versão): ${caminho}`)
  const mainDoPacote = lerDoAsar(asar, 'dist-electron/main/index.js')
  const pkgDoPacote = lerDoAsar(asar, 'package.json')
  if (!mainDoPacote || !pkgDoPacote) throw new RecusaDeIsolamento(`app.asar sem dist-electron/main/index.js ou package.json: ${caminho}`)
  const mainAtual = path.join(raizProjeto, 'dist-electron', 'main', 'index.js')
  if (!existsSync(mainAtual)) throw new RecusaDeIsolamento('build atual ausente (dist-electron/main/index.js): rode `npm run build` antes de comprovar o pacote')
  const versaoPacote = (JSON.parse(pkgDoPacote.toString('utf8')) as { version?: string }).version
  const versaoAtual = (JSON.parse(readFileSync(path.join(raizProjeto, 'package.json'), 'utf8')) as { version?: string }).version
  if (versaoPacote !== versaoAtual) throw new RecusaDeIsolamento(`versão do pacote (${versaoPacote}) difere da do repositório (${versaoAtual}): executável incompatível`)
  const distAtual = path.join(raizProjeto, 'dist-electron')
  // build local defasado em relação ao código-fonte: a comparação com o pacote não provaria nada
  if (fonteMaisRecente(raizProjeto) > statSync(mainAtual).mtimeMs + 2000) throw new RecusaDeIsolamento('build local (dist-electron) mais antigo que o código-fonte: rode `npm run build` antes de comprovar o pacote')
  // proveniência: TODOS os arquivos de dist-electron do pacote (main, preload, renderer) idênticos aos do build atual, e nenhum a mais ou a menos
  const doPacote = hashesDaPastaDoAsar(asar, 'dist-electron')
  const local = hashesDaPastaLocal(distAtual)
  const diferentes = [...new Set([...doPacote.keys(), ...local.keys()])].filter((k) => doPacote.get(k) !== local.get(k))
  if (diferentes.length > 0) throw new RecusaDeIsolamento(`o código do pacote (${caminho}) não coincide com o build atual (${diferentes.length} arquivo(s) diferentes, ex.: ${diferentes[0]}): executável OBSOLETO ou de outro commit, recusado`)
  return caminho
}

/**
 * Valida e saneia as opções de `_electron.launch`. Devolve opções novas (não altera as recebidas). Lança `RecusaDeIsolamento` quando o isolamento não está comprovado.
 */
export function prepararLancamento(opcoes: OpcoesLancamento, contexto: ContextoIsolamento = {}): OpcoesLancamento {
  const tmp = real(contexto.tmp ?? tmpdir())
  const sobTmp = (p: string): boolean => estaSob(p, tmp) || estaSob(p, contexto.tmp ?? tmpdir()) || areaDescartavel(p, { tmp, existe: existsSync }) // temporário do SO ou pasta com o marcador explícito do operador
  const args = [...(opcoes.args ?? [])]
  const env: Record<string, string | undefined> = { ...(opcoes.env ?? process.env) } // como o Playwright: `env` informado substitui o ambiente do processo

  // 1+2. banco descartável explícito e userData descartável. Sem `--user-data-dir` o Chromium usaria o perfil PADRÃO do app (`%APPDATA%\aureon-finance-portfolio`, o perfil
  //      instalado): a barreira injeta um userData ao lado do banco descartável (estável entre reinícios da mesma spec) em vez de deixar a escolha ao SO.
  const modoTeste = lerEnv(env, 'AUREON_TEST_MODE') === 'true'
  const banco = lerEnv(env, 'AUREON_DISPOSABLE_DB_PATH')
  if (modoTeste && !banco) throw new RecusaDeIsolamento('modo de teste sem AUREON_DISPOSABLE_DB_PATH: o banco precisa ser descartável e explícito')
  if (banco && !sobTmp(banco)) throw new RecusaDeIsolamento(`AUREON_DISPOSABLE_DB_PATH fora do diretório temporário: ${banco}`)
  // `--user-data-dir` só na forma canônica `--user-data-dir=<caminho>` (sem diferenciar caixa no nome do switch, que o Chromium também não diferencia): a forma de dois tokens
  // e duplicatas deixariam dúvida sobre qual valor prevalece, então são recusadas.
  const ehSwitchUserData = (a: string) => /^--user-data-dir(=|$)/i.test(a)
  const ocorrencias = args.filter(ehSwitchUserData)
  if (ocorrencias.length > 1) throw new RecusaDeIsolamento('mais de um --user-data-dir: valor efetivo ambíguo')
  if (ocorrencias.length === 1 && !/^--user-data-dir=/i.test(ocorrencias[0]!)) throw new RecusaDeIsolamento('--user-data-dir sem "=": forma não canônica (use --user-data-dir=<caminho>)')
  if (ocorrencias.length === 0) {
    if (!banco) throw new RecusaDeIsolamento('lançamento sem --user-data-dir e sem banco descartável: o app usaria o perfil padrão do usuário')
    args.push(`--user-data-dir=${path.join(path.dirname(banco), 'perfil-guarda')}`)
  } else {
    const userData = ocorrencias[0]!.slice('--user-data-dir='.length)
    if (!userData || !sobTmp(userData)) throw new RecusaDeIsolamento(`--user-data-dir fora de área descartável (${tmp} ou pasta com ${NOME_MARCADOR_DESCARTAVEL}): ${userData}`)
  }

  // 3. APPDATA/LOCALAPPDATA/TEMP/TMP: o ambiente real herdado é trocado por áreas descartáveis (segredos DPAPI, chaves e referências ficam em LOCALAPPDATA)
  const criar = contexto.criarArea ?? ((nome: string) => {
    const base = path.join(tmp, 'aureon-e2e-isolado')
    mkdirSync(base, { recursive: true })
    const area = mkdtempSync(path.join(base, `${nome}-`))
    return area
  })
  for (const nome of ['APPDATA', 'LOCALAPPDATA']) {
    const atual = lerEnv(env, nome)
    if (!atual || !sobTmp(atual)) gravarEnv(env, nome, criar(nome.toLowerCase()))
  }
  for (const nome of ['TEMP', 'TMP']) {
    const atual = lerEnv(env, nome)
    if (atual && !sobTmp(atual)) gravarEnv(env, nome, tmp)
  }

  // 4. referências locais privadas desligadas (a menos que apontem explicitamente para um arquivo sob o temporário)
  const refs = lerEnv(env, 'AUREON_REFERENCIAS_LOCAIS')
  if (!refs || !sobTmp(refs)) gravarEnv(env, 'AUREON_REFERENCIAS_LOCAIS', path.join(criar('referencias'), 'referencias-inexistentes.json'))
  gravarEnv(env, 'AUREON_SEM_CONFIG_PROJETO', 'true')
  delete env['ELECTRON_RUN_AS_NODE']
  gravarEnv(env, 'AUREON_E2E_ISOLAMENTO', 'comprovado')
  // autorizações do operador (OCR/corpus): só passam no runner de corpus autorizado; o sintético as remove do ambiente do aplicativo
  if (!contexto.corpusAutorizado) for (const nome of VARIAVEIS_DE_AUTORIZACAO) { const k = chaveDe(env, nome); if (k !== undefined) delete env[k] }
  else if (lerEnv(env, 'AUREON_AUTORIZACAO_CORPUS') !== FRASE_AUTORIZACAO_CORPUS) throw new RecusaDeIsolamento('runner de corpus sem a frase de autorização do operador')

  // 5. executável empacotado: identificação explícita + provenance
  const resultado: OpcoesLancamento = { ...opcoes, args, env }
  if (opcoes.executablePath !== undefined) resultado.executablePath = validarExecutavelEmpacotado(opcoes.executablePath, contexto)
  else if (args[0] && /dist-electron[\\/]main[\\/]index\.js$/.test(args[0]) && !existsSync(path.resolve(args[0]))) throw new RecusaDeIsolamento(`build ausente: ${args[0]} (rode \`npm run build\`)`)
  return resultado
}
