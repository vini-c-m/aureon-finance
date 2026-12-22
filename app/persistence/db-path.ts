/**
 * Resolução do caminho do banco SQLite — isolamento explícito entre
 * ambiente de teste e ambiente de produção ("Dados reais").
 *
 * Nunca deriva um caminho de teste a partir do caminho de produção, e
 * nunca abre o banco de produção quando o modo de teste está ativo.
 */

import { createHash } from 'node:crypto'
import { existsSync, readFileSync } from 'node:fs'
import path from 'node:path'

export type DatabaseMode = 'production' | 'test'

export interface ResolveDatabasePathInput {
  mode: DatabaseMode
  /** Obrigatório em modo 'test': caminho explícito de um banco disposable. */
  disposablePath?: string
  /** Obrigatório em modo 'production': diretório de dados do usuário (Electron userData). */
  productionDataDir?: string
}

export const PRODUCTION_DB_FILENAME = 'aureon.db'

/** Nome do app esperado (`package.json` "name") — a identidade que o Electron precisa reconhecer para que `app.getPath('userData')` resolva ao diretório de dados correto deste app. */
export const NOME_APP_ESPERADO = 'aureon-finance-portfolio'

export class DatabaseConfigurationError extends Error {}

/**
 * Incidente real (rollout, 2026-09-28): lançar o Electron apontando DIRETO para um arquivo `.js`
 * (`dist-electron/main/index.js`), em vez do diretório do app, faz o Electron não reconhecer a identidade do
 * app — `app.getName()` cai para o padrão genérico `"Electron"` — e `app.getPath('userData')` resolve para
 * uma pasta ERRADA (`%APPDATA%/Electron`, possivelmente já usada por outro processo Electron não relacionado
 * no mesmo perfil de usuário). O banco de produção real nunca foi tocado (o caminho errado apontava para OUTRA
 * pasta), mas o incidente só não causou dano por essa pasta acidentalmente já não conter dado de terceiro. Esta
 * classe/verificação fecha a lacuna: NUNCA confiar em `app.getPath('userData')` para o modo produção sem antes
 * confirmar que a identidade do app é a esperada. Só se aplica ao modo produção — o modo teste já é seguro por
 * construção (exige `AUREON_DISPOSABLE_DB_PATH` explícito, nunca deriva de `userData`, então uma identidade de
 * app errada não tem como desviar o caminho do banco).
 */
export class IdentidadeAppInesperadaError extends DatabaseConfigurationError {}

export interface VerificacaoIdentidadeAppInput {
  /** `app.getName()` no momento da abertura. */
  appName: string
  /** `app.getPath('userData')` no momento da abertura. */
  userDataDir: string
  /** `app.getPath('appData')` no momento da abertura — a RAIZ da qual `userData` deveria ser `<appData>/aureon-finance-portfolio`. */
  appDataDir: string
}

const normalizarCaminho = (p: string) => path.resolve(p).replace(/[\\/]+$/, '').toLowerCase()

/**
 * Compara o caminho ABSOLUTO NORMALIZADO de `userDataDir` com `<appDataDir>/aureon-finance-portfolio` — nunca só o
 * último segmento do caminho (correção pós-endurecimento: comparar só o nome final aceitaria um caminho FALSO
 * que termina no mesmo nome, ex. `C:\Temp\qualquercoisa\aureon-finance-portfolio`, sem ter NENHUMA relação com o
 * `%APPDATA%` real). `path.resolve` + normalização de caixa fecha variações de maiúsculas/minúsculas e barras
 * finais (Windows não diferencia caixa no sistema de arquivos padrão).
 */
export function verificarIdentidadeAppAntesDeAbrir(input: VerificacaoIdentidadeAppInput): void {
  const problemas: string[] = []
  if (input.appName !== NOME_APP_ESPERADO) {
    problemas.push(`identidade do app = "${input.appName}" (esperado "${NOME_APP_ESPERADO}")`)
  }
  const esperado = path.resolve(input.appDataDir, NOME_APP_ESPERADO)
  if (normalizarCaminho(input.userDataDir) !== normalizarCaminho(esperado)) {
    problemas.push(`diretório de dados do usuário = "${input.userDataDir}" (esperado "${esperado}")`)
  }
  if (problemas.length > 0) {
    throw new IdentidadeAppInesperadaError(
      `Identidade/caminho inesperados antes de abrir o banco de produção: ${problemas.join('; ')}. ` +
        'Isso acontece quando o Electron é lançado apontando direto para um arquivo (ex.: dist-electron/main/index.js) ' +
        'em vez do diretório do app (que tem o package.json com a identidade correta). ' +
        'Abortando ANTES de qualquer leitura ou escrita de banco, backup ou chave.'
    )
  }
}

/**
 * Portão de hash ESPERADO — só para uso deliberado num rollout real: o operador
 * informa o hash conferido na auditoria pré-voo (fora do app, por `sha256sum`) via `AUREON_ROLLOUT_HASH_ESPERADO`;
 * se o arquivo no caminho resolvido não bater com esse hash, aborta ANTES de `abrirBancoProtegido` (nunca
 * cria backup, nunca lê a chave, nunca migra). `hashEsperado` ausente/vazio = portão DESLIGADO (comportamento
 * de sempre para qualquer uso normal do app — nunca há um hash esperado para uma sessão comum).
 *
 * Com o portão LIGADO, um banco AUSENTE no caminho resolvido também é recusado (correção pós-endurecimento):
 * um rollout que informa um hash esperado sempre espera um banco EXISTENTE ali — se não existe, o caminho
 * resolvido provavelmente está errado (exatamente o sintoma do incidente original: identidade/userData
 * apontando para uma pasta nova e vazia). Nunca presumir "primeira execução" quando o operador já declarou
 * que esperava encontrar um banco específico.
 */
export class HashInesperadoError extends DatabaseConfigurationError {}

export function verificarHashEsperadoAntesDeAbrir(caminhoBanco: string, hashEsperado: string | undefined): void {
  const esperado = hashEsperado?.trim().toLowerCase()
  if (!esperado) return
  if (!existsSync(caminhoBanco)) {
    throw new HashInesperadoError(
      `Banco ausente em "${caminhoBanco}", mas AUREON_ROLLOUT_HASH_ESPERADO está definido — o rollout espera um banco EXISTENTE neste caminho. ` +
        'Abortando ANTES de qualquer backup, leitura de chave ou migration — confira se o caminho resolvido é mesmo o banco pretendido.'
    )
  }
  const atual = createHash('sha256').update(readFileSync(caminhoBanco)).digest('hex')
  if (atual !== esperado) {
    throw new HashInesperadoError(
      `Hash do banco diverge do esperado pelo rollout (esperado ${esperado.slice(0, 12)}…, obtido ${atual.slice(0, 12)}…). ` +
        'Abortando ANTES de qualquer backup, leitura de chave ou migration — confira se o caminho resolvido é mesmo o banco pretendido.'
    )
  }
}

export function resolveDatabasePath(input: ResolveDatabasePathInput): string {
  if (input.mode === 'test') {
    const path = input.disposablePath?.trim()
    if (!path) {
      throw new DatabaseConfigurationError(
        'Modo de teste ativo sem banco disposable explícito (AUREON_DISPOSABLE_DB_PATH). ' +
          'Abortando antes de abrir qualquer banco para nunca tocar o banco de produção.'
      )
    }
    return path
  }

  const dir = input.productionDataDir?.trim()
  if (!dir) {
    throw new DatabaseConfigurationError(
      'Diretório de dados de produção não informado (esperado app.getPath("userData")).'
    )
  }
  return `${dir}/${PRODUCTION_DB_FILENAME}`
}
