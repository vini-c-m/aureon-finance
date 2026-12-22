import { readFileSync } from 'node:fs'
import path from 'node:path'
import { describe, expect, it } from 'vitest'
import { NOME_APP_ESPERADO } from '../../../app/persistence/db-path'
import { PASTA_SEGREDOS_PRODUCAO } from '../../../app/secrets/caminhos-segredos'

/**
 * Guarda estática do script do instalador. NÃO é a prova do comportamento — a prova é o ciclo NSIS real (instalar, desinstalar, reinstalar
 * atualizar) em conta Windows isolada. Aqui só se garante que o script continua ligado ao build, usa os mesmos nomes de pasta do aplicativo e nunca apaga.
 */
const raiz = path.resolve(__dirname, '..', '..', '..')
const script = readFileSync(path.join(raiz, 'instalador', 'perfil-reinstalacao.nsh'), 'utf8')
const semComentarios = script.split(/\r?\n/).filter((l) => !l.trim().startsWith(';')).join('\n')

describe('instalador: reinstalação × atualização', () => {
  it('está ligado ao build NSIS', () => {
    const pkg = JSON.parse(readFileSync(path.join(raiz, 'package.json'), 'utf8')) as { build: { nsis: { include?: string } } }
    expect(pkg.build.nsis.include).toBe('instalador/perfil-reinstalacao.nsh')
  })

  it('usa as mesmas pastas do aplicativo (dados e segredos)', () => {
    expect(semComentarios).toContain(`!define /ifndef AUREON_PASTA_DADOS "${NOME_APP_ESPERADO}"`)
    expect(semComentarios).toContain(`!define /ifndef AUREON_PASTA_SEGREDOS "${PASTA_SEGREDOS_PRODUCAO}"`)
  })

  it('decide no início (customInit), antes de instalar arquivos, pela chave de desinstalação', () => {
    expect(semComentarios).toMatch(/!macro customInit[\s\S]*UNINSTALL_REGISTRY_KEY[\s\S]*Rename[\s\S]*!macroend/)
    expect(semComentarios).not.toMatch(/!macro customInstall\b/)
  })

  it('nunca apaga: só renomeia, e desfaz se a segunda pasta falhar', () => {
    expect(semComentarios).not.toMatch(/\b(RMDir|Delete)\b/)
    const desfazer = semComentarios.slice(semComentarios.indexOf('aureonFalhou:'))
    expect(desfazer).toContain('Rename "$aureonDestinoDados" "$APPDATA\\${AUREON_PASTA_DADOS}"')
    expect(desfazer).toContain('Rename "$aureonDestinoSegredos" "$LOCALAPPDATA\\${AUREON_PASTA_SEGREDOS}"')
    expect(desfazer.indexOf('Quit')).toBeGreaterThan(desfazer.indexOf('Rename'))
  })
})
