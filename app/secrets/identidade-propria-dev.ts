import { existsSync, mkdirSync, unlinkSync, writeFileSync } from 'node:fs'
import path from 'node:path'
import { caminhoSegredo } from './caminhos-segredos.js'
import { Dpapi, isPlatformSupported } from '@primno/dpapi'
import { lerCredencialDpapi } from './credencial-dpapi-dev.js'
import { normalizarIdentidade } from '../domain/pix-proprio.js'

/**
 * LEGADO: o cadastro de identidades foi eliminado — transferência própria agora vem de prova documental. Este arquivo só permanece para que o backup e a restauração continuem preservando o que já existe em máquinas antigas; nada o lê para classificar. Antes: identidades próprias do titular, para detectar PIX entre contas
 * próprias (conhecimento do usuário). Mesmo mecanismo
 * de desenvolvimento das credenciais C6/Itaú (`credencial-dpapi-dev.ts`):
 * arquivo local cifrado por DPAPI (escopo CurrentUser), cadastrado uma
 * única vez fora do app via PowerShell
 * `Read-Host -AsSecureString | ConvertFrom-SecureString | Set-Content`,
 * NUNCA commitado, nunca hardcoded em código/teste. Conteúdo esperado:
 * uma identidade por linha (nome completo como aparece nos PIX do
 * usuário); múltiplas linhas cobrem apelidos/variações de grafia
 * observadas, se existirem.
 *
 * Ausência do arquivo é o caso normal (a maioria dos ambientes de
 * desenvolvimento/teste não tem esse dado do usuário) — devolve lista
 * vazia, nunca erro: sem identidade configurada, `determinarTipoEconomico
 * Automatico` simplesmente nunca deriva `TransferenciaInterna` por PIX
 * (mesmo comportamento de antes desta funcionalidade existir).
 */

/**
 * Isolamento por banco descartável: quando `AUREON_DISPOSABLE_DB_PATH` está definido (uma sessão real
 * contra um banco descartável — Electron em `AUREON_TEST_MODE` ou um teste que abre esse banco
 * diretamente), o caminho é derivado do MESMO diretório do banco — nunca o arquivo persistente real do
 * desenvolvedor, mesmo que ele já exista nesta máquina. Isso fecha o risco de um teste (cadastrar/
 * editar/remover pela UI) ler, mover ou sobrescrever a identidade real de quem está rodando os testes.
 *
 * Deliberadamente NÃO chaveado por `AUREON_TEST_MODE` sozinho: testes de integração que já isolam
 * `LOCALAPPDATA` (variável de ambiente própria, nunca `AUREON_DISPOSABLE_DB_PATH`) precisam continuar
 * resolvendo pelo caminho de produção de sempre — `tests/integration/identidade-propria-persistente.test.ts`
 * e `identidade-propria-ui.test.ts` prova isso deliberadamente rodando com `AUREON_TEST_MODE=true`
 * (herdado do script `test:integration`) e exigindo o caminho baseado em `LOCALAPPDATA` mesmo assim.
 * Sem `AUREON_DISPOSABLE_DB_PATH`: caminho fixo em `%LOCALAPPDATA%`, `null` só se a variável não
 * estiver definida — comportamento de sempre, intocado.
 */
export function caminhoIdentidadePropriaDev(env: NodeJS.ProcessEnv = process.env): string | null {
  const disposable = env['AUREON_DISPOSABLE_DB_PATH']?.trim()
  if (disposable) {
    return path.join(path.dirname(disposable), 'identidade-propria-teste.dpapi')
  }
  return caminhoSegredo('identidade-propria.dpapi', env)
}

export function lerIdentidadesPropriasDev(caminhoArquivo: string): readonly string[] {
  const resultado = lerCredencialDpapi(caminhoArquivo)
  if (!resultado.presente) return []
  return resultado.senha
    .split(/\r?\n/)
    .map((linha) => normalizarIdentidade(linha))
    .filter((linha) => linha.length > 0)
}

/** Resultado da leitura para EXIBIÇÃO na UI — distingue "arquivo ausente" (caso normal, lista vazia
 * legítima) de uma falha REAL de leitura (`decrypt_failed`/`plataforma_nao_suportada`), que nunca pode
 * virar lista vazia silenciosa: uma falha de leitura não é prova de que não há identidade cadastrada. */
export type LeituraIdentidadesPropriasBrutas = { ok: true; identidades: readonly string[] } | { ok: false }

/**
 * Leitura para EXIBIÇÃO na UI de Configurações — preserva a grafia original
 * (nunca normalizada/minúscula) de cada linha, só para o usuário reconhecer
 * o que cadastrou. Nenhum match em produção usa esta lista
 * continua normalizando na comparação, então a grafia salva aqui nunca
 * afeta a correspondência. Mesmo arquivo, mesmo mecanismo — nunca um
 * segundo armazenamento.
 */
export function lerIdentidadesPropriasBrutas(caminhoArquivo: string): LeituraIdentidadesPropriasBrutas {
  const resultado = lerCredencialDpapi(caminhoArquivo)
  if (resultado.presente) {
    return { ok: true, identidades: resultado.senha.split(/\r?\n/).map((linha) => linha.trim()).filter((linha) => linha.length > 0) }
  }
  if (resultado.motivo === 'arquivo_ausente') return { ok: true, identidades: [] }
  return { ok: false }
}

/**
 * Escrita real (UI de Configurações — correção "identidade não pode
 * depender de script/terminal"): substitui a lista inteira, cifrada pelo
 * MESMO binding DPAPI (`CurrentUser`, sem entropia adicional) e no MESMO
 * caminho que `lerIdentidadesPropriasDev`/`lerIdentidadesPropriasBrutas`
 * leem — nunca um armazenamento paralelo. Grafia como o usuário digitou é
 * preservada (normalização só acontece no momento do match). Lista vazia
 * é uma escrita válida (remover a última identidade cadastrada): `CryptProtectData`
 * rejeita buffer de tamanho zero (erro nativo 87, comprovado empiricamente) — em vez de
 * cifrar uma string vazia, o arquivo é simplesmente apagado, com o mesmo significado que
 * "nunca configurado" já tem para `lerCredencialDpapi` (`arquivo_ausente` → lista vazia).
 */
export function escreverIdentidadesPropriasDev(caminhoArquivo: string, identidades: readonly string[]): void {
  if (!isPlatformSupported) {
    throw new Error('Armazenamento seguro do sistema operacional indisponível.')
  }
  const linhas = identidades.map((linha) => linha.trim()).filter((linha) => linha.length > 0)
  if (linhas.length === 0) {
    if (existsSync(caminhoArquivo)) unlinkSync(caminhoArquivo)
    return
  }
  const buffer = Buffer.from(linhas.join('\n'), 'utf16le')
  const protegido = Dpapi.protectData(buffer, null, 'CurrentUser')
  buffer.fill(0)
  mkdirSync(path.dirname(caminhoArquivo), { recursive: true })
  writeFileSync(caminhoArquivo, Buffer.from(protegido).toString('hex'), 'utf-8')
}

/**
 * Atalho SOMENTE para AUREON_TEST_MODE/demo — variável de ambiente em vez
 * de arquivo DPAPI, para configurar a identidade própria numa sessão de
 * demonstração sem precisar do passo de cadastro por PowerShell. Nunca
 * ativa em produção: a checagem de `AUREON_TEST_MODE === 'true'` é
 * obrigatória e nunca pulada, mesmo que a variável de identidade esteja
 * definida no ambiente (ex.: resíduo de uma sessão de teste anterior).
 * Nunca commitado (é uma variável de ambiente, nunca um arquivo do repo);
 * ausência é o caso normal e devolve lista vazia, nunca erro.
 */
export function obterIdentidadesPropriasDemo(env: NodeJS.ProcessEnv = process.env): readonly string[] {
  if (env['AUREON_TEST_MODE'] !== 'true') return []
  const valor = env['AUREON_IDENTIDADE_PROPRIA_DEMO']
  if (!valor) return []
  return valor
    .split(/[,;\n]/)
    .map((parte) => normalizarIdentidade(parte))
    .filter((parte) => parte.length > 0)
}
