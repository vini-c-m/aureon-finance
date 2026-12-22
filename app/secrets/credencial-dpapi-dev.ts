import { existsSync, mkdirSync, readFileSync, unlinkSync, writeFileSync } from 'node:fs'
import path from 'node:path'
import { caminhoSegredo } from './caminhos-segredos.js'
import { Dpapi, isPlatformSupported } from '@primno/dpapi'

/**
 * Credencial DPAPI (blob hex, escopo CurrentUser) dos documentos protegidos
 * (C6 Extrato, C6 Fatura, Itaú Fatura). `@primno/dpapi` é um binding nativo
 * prebuilt (N-API) para `CryptProtectData`/`CryptUnprotectData`, sem exigir
 * toolchain de compilação no ambiente — não é o mesmo formato de
 * `app/secrets/secure-store.ts` (que embrulha `safeStorage`, mecanismo
 * diferente).
 *
 * Cadastro/troca/remoção pela UI de Configurações (correção "senha não pode
 * depender de script/terminal", mesmo princípio já aplicado a
 * `identidade-propria-dev.ts`) — mesmo arquivo e mesmo formato que o
 * cadastro manual anterior via PowerShell já produzia, nunca um
 * armazenamento paralelo: uma credencial cadastrada pela UI é lida
 * exatamente pelo mesmo `lerCredencialDpapi` que o pipeline de importação
 * já usa.
 *
 * Nunca loga, retorna ou expõe nada além de presente/ausente e
 * sucesso/falha ("Segredos" — guardrail de debug de segredo).
 */

export type ResultadoLeituraCredencial =
  | { presente: true; senha: string }
  | { presente: false; motivo: 'arquivo_ausente' | 'decrypt_failed' | 'plataforma_nao_suportada' }

/**
 * Isolamento em teste: SEMPRE via `LOCALAPPDATA` (nunca uma chave própria por banco descartável) — é o
 * mecanismo já estabelecido e usado por toda a suíte existente que combina banco descartável real com
 * credencial C6/Itaú real (`c6-fatura.spec.ts`, `itau-fatura.spec.ts`, `resolucao-fatura-c6.spec.ts`,
 * `competencia-itau-por-vencimento.spec.ts`, entre outros): esses testes definem `AUREON_DISPOSABLE_DB_PATH`
 * (isolamento do banco) E precisam da credencial REAL do desenvolvedor ao mesmo tempo — uma chave de
 * isolamento própria por `AUREON_DISPOSABLE_DB_PATH` quebraria todos eles. Testes que precisam de uma
 * credencial SINTÉTICA (nunca a real) isolam sobrescrevendo `LOCALAPPDATA` para um diretório descartável
 * antes de abrir o app/chamar estas funções — mesmo padrão já usado por
 * `tests/integration/helpers-escopo-fatura.ts` (`instalarCredenciaisSinteticas`).
 */
function resolverCaminho(nomeArquivo: string, env: NodeJS.ProcessEnv): string | null {
  return caminhoSegredo(nomeArquivo, env)
}

/** Caminho da credencial C6 Extrato. `null` se `LOCALAPPDATA` não estiver definido. */
export function caminhoCredencialC6ExtratoDev(env: NodeJS.ProcessEnv = process.env): string | null {
  return resolverCaminho('c6-extrato-conta.dpapi', env)
}

/**
 * Caminho da credencial C6 Fatura — arquivo EXPLICITAMENTE separado do
 * extrato: nunca reutilizar a credencial do extrato para
 * desbloquear uma fatura, mesmo sendo a mesma instituição.
 */
export function caminhoCredencialC6FaturaDev(env: NodeJS.ProcessEnv = process.env): string | null {
  return resolverCaminho('c6-fatura-master.dpapi', env)
}

/** Caminho da credencial da fatura Itaú — arquivo próprio, sem relação com as credenciais C6. */
export function caminhoCredencialItauFaturaDev(env: NodeJS.ProcessEnv = process.env): string | null {
  return resolverCaminho('itau-fatura.dpapi', env)
}

export function lerCredencialDpapi(caminhoArquivo: string): ResultadoLeituraCredencial {
  if (!isPlatformSupported) {
    return { presente: false, motivo: 'plataforma_nao_suportada' }
  }
  if (!existsSync(caminhoArquivo)) {
    return { presente: false, motivo: 'arquivo_ausente' }
  }
  try {
    const hex = readFileSync(caminhoArquivo, 'utf-8').trim()
    const bytesProtegidos = Buffer.from(hex, 'hex')
    const bytesDecifrados = Dpapi.unprotectData(bytesProtegidos, null, 'CurrentUser')
    const senha = Buffer.from(bytesDecifrados).toString('utf16le')
    return { presente: true, senha }
  } catch {
    return { presente: false, motivo: 'decrypt_failed' }
  }
}

/**
 * Cadastro/troca pela UI: substitui o conteúdo inteiro do arquivo (nunca acrescenta), cifrado pelo MESMO
 * binding DPAPI (`CurrentUser`, sem entropia adicional) que `lerCredencialDpapi` já lê. Senha vazia é
 * rejeitada aqui (nunca uma senha vazia "cadastrada" — usar `removerCredencialDpapi` para limpar).
 */
export function definirCredencialDpapi(caminhoArquivo: string, senha: string): void {
  if (!isPlatformSupported) {
    throw new Error('Armazenamento seguro do sistema operacional indisponível.')
  }
  if (senha.length === 0) {
    throw new Error('Senha vazia — use a remoção para limpar uma credencial cadastrada.')
  }
  const buffer = Buffer.from(senha, 'utf16le')
  const protegido = Dpapi.protectData(buffer, null, 'CurrentUser')
  buffer.fill(0)
  mkdirSync(path.dirname(caminhoArquivo), { recursive: true })
  writeFileSync(caminhoArquivo, Buffer.from(protegido).toString('hex'), 'utf-8')
}

/** Remoção pela UI: apaga o arquivo se existir. Arquivo já ausente não é erro (idempotente). */
export function removerCredencialDpapi(caminhoArquivo: string): void {
  if (existsSync(caminhoArquivo)) unlinkSync(caminhoArquivo)
}
