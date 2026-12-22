import { copyFileSync, existsSync, lstatSync, mkdirSync, readdirSync, readFileSync, renameSync, statSync, unlinkSync, writeFileSync } from 'node:fs'
import path from 'node:path'

/**
 * Pasta ÚNICA dos segredos locais. Todos os arquivos DPAPI do perfil (PIN, chave da base, credenciais de PDF, identidades
 * próprias, contrapartes sensíveis) ficam em `%LOCALAPPDATA%\<pasta>\secrets`:
 *  - aplicativo INSTALADO (empacotado, fora do modo de teste) → `AureonFinancePortfolio` (produção);
 *  - desenvolvimento e testes → `AureonFinancePortfolioDev` (preserva a suíte e separa as credenciais de desenvolvimento das de produção nesta máquina).
 *
 * O perfil é escolhido UMA vez pelo processo principal (`definirPerfilSegredos`), a partir de `app.isPackaged` — nunca por variável de ambiente. Sem a
 * chamada, vale desenvolvimento (testes unitários/integração). Nada aqui lê ou imprime conteúdo de segredo.
 */
export type PerfilSegredos = 'producao' | 'desenvolvimento'

export const PASTA_SEGREDOS_PRODUCAO = 'AureonFinancePortfolio'
export const PASTA_SEGREDOS_DESENVOLVIMENTO = 'AureonFinancePortfolioDev'

let perfilAtual: PerfilSegredos = 'desenvolvimento'

export function definirPerfilSegredos(perfil: PerfilSegredos): void {
  perfilAtual = perfil
}

export function perfilSegredos(): PerfilSegredos {
  return perfilAtual
}

/** `%LOCALAPPDATA%\<pasta do perfil>\secrets`; `null` sem `LOCALAPPDATA`. */
export function pastaSegredos(env: NodeJS.ProcessEnv = process.env, perfil: PerfilSegredos = perfilAtual): string | null {
  const base = env['LOCALAPPDATA']
  if (!base) return null
  return path.join(base, perfil === 'producao' ? PASTA_SEGREDOS_PRODUCAO : PASTA_SEGREDOS_DESENVOLVIMENTO, 'secrets')
}

export function caminhoSegredo(nomeArquivo: string, env: NodeJS.ProcessEnv = process.env): string | null {
  const pasta = pastaSegredos(env)
  return pasta === null ? null : path.join(pasta, nomeArquivo)
}

/** Só arquivos DPAPI de primeiro nível, nome simples (nada de subpastas, links ou temporários). */
const ARQUIVO_SEGREDO = /^[a-z0-9][a-z0-9.-]*\.dpapi$/i

/**
 * Os arquivos DPAPI do perfil existem em DOIS formatos legítimos: bytes brutos do blob (PIN, chave da base) e TEXTO hexadecimal do blob
 * (credenciais de PDF, identidades próprias, contrapartes sensíveis — `definirCredencialDpapi` e afins gravam `.toString('hex')`). A conferência
 * da migração precisa abrir o blob no formato em que ele está; a cópia em si continua byte a byte (o formato do arquivo nunca muda).
 * Devolve os blobs candidatos (bruto e, se o conteúdo for hexadecimal válido, o decodificado) — nada aqui é registrado ou exibido.
 */
const TEXTO_HEXADECIMAL = /^(?:[0-9a-f]{2})+$/i
export function blobsDpapiCandidatos(bytes: Uint8Array): Uint8Array[] {
  const candidatos: Uint8Array[] = [bytes]
  const texto = Buffer.from(bytes).toString('latin1').trim()
  if (TEXTO_HEXADECIMAL.test(texto)) candidatos.push(new Uint8Array(Buffer.from(texto, 'hex')))
  return candidatos
}

/** Legível pelo protetor desta conta em QUALQUER um dos formatos aceitos (bruto ou hexadecimal). */
export function blobDpapiLegivel(bytes: Uint8Array, podeAbrir: (blob: Uint8Array) => boolean): boolean {
  for (const blob of blobsDpapiCandidatos(bytes)) {
    try {
      if (podeAbrir(blob)) return true
    } catch {
      // formato não aceito por este candidato: tenta o próximo
    }
  }
  return false
}

export type EstadoCopiaSegredo = 'copiado' | 'ja-presente' | 'decrypt_failed' | 'falha-copia'

/**
 * Situação do PIN de privacidade depois da migração. O PIN vive em três arquivos (principal `.dpapi`, cópia `.dpapi.bak` e sentinela `.ativo`) e a
 * regra é FAIL-CLOSED: se a origem indica que havia PIN, a produção NUNCA pode ficar sem PIN só porque a cópia falhou.
 *  - `sem-pin-na-origem`: nenhum indício de PIN na pasta antiga; nada foi criado.
 *  - `ja-em-producao`: produção já tem o PIN (principal ou cópia); o de produção vence e nada foi tocado.
 *  - `migrado`: o PIN legível foi trazido (principal e/ou cópia).
 *  - `bloqueado-ilegivel`: havia PIN, mas nada legível pôde ser trazido; a sentinela está em produção e o aplicativo ficará BLOQUEADO
 *    (estado `ilegivel` do serviço do PIN). O PIN nunca é removido, desativado ou redefinido.
 *  - `nao-garantido`: havia PIN, nada legível foi trazido E a sentinela não pôde ser gravada: o chamador NÃO pode abrir o aplicativo.
 */
export type SituacaoPinMigracao = 'sem-pin-na-origem' | 'ja-em-producao' | 'migrado' | 'bloqueado-ilegivel' | 'nao-garantido'

export interface ResultadoMigracaoSegredos {
  /** Só estados por arquivo; o nome do arquivo é técnico (sem dado do usuário). Nenhum conteúdo. */
  arquivos: Array<{ nome: string; estado: EstadoCopiaSegredo }>
  pin: SituacaoPinMigracao
}

const PIN_PRINCIPAL = 'pin-privacidade.dpapi'
const PIN_COPIA = `${PIN_PRINCIPAL}.bak`
const PIN_SENTINELA = 'pin-privacidade.ativo'
const CONTEUDO_SENTINELA = '{"v":1}'

/** Pode existir? Só ENOENT/ENOTDIR provam ausência; qualquer outro erro (permissão, I/O) conta como "existe": nunca se conclui "sem PIN" por não conseguir olhar. */
function podeExistir(caminho: string): boolean {
  try {
    lstatSync(caminho)
    return true
  } catch (e) {
    const codigo = (e as NodeJS.ErrnoException).code
    return !(codigo === 'ENOENT' || codigo === 'ENOTDIR')
  }
}

/** Há QUALQUER indício de PIN (principal, cópia ou sentinela) na pasta antiga? Usado também pelo chamador se a migração lançar exceção (nunca se conclui "sem PIN" sem olhar). */
export function indicioDePinNaOrigem(env: NodeJS.ProcessEnv = process.env): boolean {
  const origem = pastaSegredos(env, 'desenvolvimento')
  if (origem === null) return false
  return [PIN_PRINCIPAL, PIN_COPIA, PIN_SENTINELA].some((n) => podeExistir(path.join(origem, n)))
}

function arquivoRegular(caminho: string): boolean {
  try {
    return statSync(caminho).isFile()
  } catch {
    return false
  }
}

function lerLegivel(caminho: string, podeAbrir: (bytes: Uint8Array) => boolean): boolean {
  try {
    return blobDpapiLegivel(new Uint8Array(readFileSync(caminho)), podeAbrir)
  } catch {
    return false
  }
}

/** Cópia conferida (byte a byte + leitura DPAPI) por temporário + rename. `true` = o destino final existe e confere. Nunca altera a origem. */
function copiarConferido(de: string, para: string, pastaDestino: string, podeAbrir: (bytes: Uint8Array) => boolean): boolean {
  const temporario = `${para}.copiando`
  try {
    mkdirSync(pastaDestino, { recursive: true })
    if (existsSync(temporario)) unlinkSync(temporario) // sobra de uma cópia interrompida: nunca é o segredo válido
    copyFileSync(de, temporario)
    const copia = readFileSync(temporario)
    if (!copia.equals(readFileSync(de)) || !blobDpapiLegivel(new Uint8Array(copia), podeAbrir)) throw new Error('divergente')
    renameSync(temporario, para)
    return true
  } catch {
    try {
      if (existsSync(temporario)) unlinkSync(temporario)
    } catch {
      // melhor esforço: o temporário nunca é lido como segredo
    }
    return false
  }
}

/**
 * Migração POR CÓPIA da pasta de desenvolvimento para a de produção (instalações anteriores gravavam em `AureonFinancePortfolioDev`). Para cada arquivo DPAPI
 * de primeiro nível: se o destino já existe, nada é feito (o de produção vence); senão a cópia vai para um temporário, é conferida byte a byte E
 * pela leitura DPAPI (`podeAbrir`, no formato bruto OU hexadecimal do arquivo), e só então é renomeada para o nome final. A ORIGEM NUNCA É APAGADA nem alterada. Uma origem ilegível pelo DPAPI
 * desta conta (`decrypt_failed`) não é copiada: o app segue como se o segredo estivesse ausente (ex.: o código de ativação será pedido).
 * Idempotente: rodar de novo não muda nada.
 *
 * EXCEÇÃO deliberada — o PIN: "como se estivesse ausente" seria FAIL-OPEN (o app abriria sem PIN). Havendo QUALQUER indício de PIN na origem
 * (principal, cópia ou sentinela) e nenhum PIN em produção, a sentinela é gravada ANTES de qualquer cópia (uma interrupção em qualquer ponto deixa o
 * estado fechado), a cópia de segurança do PIN vem junto quando o principal não pôde vir (o serviço do PIN restaura o principal a partir dela) e, sem
 * nada legível, produção fica só com a sentinela = PIN configurado e ilegível = aplicativo bloqueado. Nada aqui remove, desativa ou redefine PIN.
 * A retomada é rodar de novo: a sentinela já existente não impede a cópia do que antes falhou.
 */
export function migrarSegredosParaProducao(opcoes: { env?: NodeJS.ProcessEnv; podeAbrir: (bytes: Uint8Array) => boolean }): ResultadoMigracaoSegredos {
  const env = opcoes.env ?? process.env
  const origem = pastaSegredos(env, 'desenvolvimento')
  const destino = pastaSegredos(env, 'producao')
  const resultado: ResultadoMigracaoSegredos = { arquivos: [], pin: 'sem-pin-na-origem' }
  if (origem === null || destino === null || !existsSync(origem)) return resultado

  // --- PIN: indícios na origem e situação da produção, ANTES de qualquer cópia ---
  const deOrigem = { principal: path.join(origem, PIN_PRINCIPAL), copia: path.join(origem, PIN_COPIA), sentinela: path.join(origem, PIN_SENTINELA) }
  const emProducao = { principal: path.join(destino, PIN_PRINCIPAL), copia: path.join(destino, PIN_COPIA), sentinela: path.join(destino, PIN_SENTINELA) }
  const havia = indicioDePinNaOrigem(env)
  const jaEmProducao = podeExistir(emProducao.principal) || podeExistir(emProducao.copia)
  if (havia && !jaEmProducao && !existsSync(emProducao.sentinela)) {
    try {
      mkdirSync(destino, { recursive: true })
      const temporario = `${emProducao.sentinela}.tmp`
      writeFileSync(temporario, CONTEUDO_SENTINELA)
      renameSync(temporario, emProducao.sentinela)
    } catch {
      // tratado no fim: sem nenhum PIN legível em produção isto vira 'nao-garantido'
    }
  }

  let nomes: string[] = []
  try {
    nomes = readdirSync(origem).filter((n) => ARQUIVO_SEGREDO.test(n)).sort()
  } catch {
    nomes = [] // pasta ilegível: o PIN acima já foi tratado por caminho explícito
  }
  for (const nome of nomes) {
    const de = path.join(origem, nome)
    const para = path.join(destino, nome)
    if (!arquivoRegular(de)) continue
    if (existsSync(para)) {
      resultado.arquivos.push({ nome, estado: 'ja-presente' })
      continue
    }
    let bytes: Uint8Array
    try {
      bytes = new Uint8Array(readFileSync(de))
    } catch {
      resultado.arquivos.push({ nome, estado: 'falha-copia' })
      continue
    }
    if (!blobDpapiLegivel(bytes, opcoes.podeAbrir)) {
      resultado.arquivos.push({ nome, estado: 'decrypt_failed' })
      continue
    }
    resultado.arquivos.push({ nome, estado: copiarConferido(de, para, destino, opcoes.podeAbrir) ? 'copiado' : 'falha-copia' })
  }

  // --- PIN: cópia de segurança quando o principal não veio; depois a situação final (fail-closed) ---
  if (!havia) return resultado
  if (jaEmProducao) return { ...resultado, pin: 'ja-em-producao' }
  const principalVeio = lerLegivel(emProducao.principal, opcoes.podeAbrir)
  if (!principalVeio && !existsSync(emProducao.copia) && arquivoRegular(deOrigem.copia) && lerLegivel(deOrigem.copia, opcoes.podeAbrir)) {
    copiarConferido(deOrigem.copia, emProducao.copia, destino, opcoes.podeAbrir)
  }
  if (principalVeio || lerLegivel(emProducao.copia, opcoes.podeAbrir)) resultado.pin = 'migrado'
  else resultado.pin = existsSync(emProducao.sentinela) ? 'bloqueado-ilegivel' : 'nao-garantido'
  return resultado
}
