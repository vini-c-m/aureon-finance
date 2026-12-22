import { describe, expect, it } from 'vitest'
import { readdirSync, readFileSync, statSync } from 'node:fs'
import path from 'node:path'
import { EXCECOES_VIDRO } from './liquid-glass-excecoes.js'

/**
 * Cobertura estática do Liquid Glass: toda classe de <button> do renderer precisa estar coberta por liquid-glass.css
 * (ou ser uma exceção DOCUMENTADA, com motivo, em liquid-glass-excecoes.ts). Pega botões de estados que nenhuma tela de teste exibe (formulários, modais, erros).
 * Botões SEM className são estilizados pelo contêiner (nav, seletor de mês, links de performance) e são checados pela varredura E2E.
 */
const RAIZ = path.resolve(process.cwd(), 'app/renderer/src')
const css = readFileSync(path.join(RAIZ, 'liquid-glass.css'), 'utf8')
/** Classes de botão que NÃO levam vidro: lista DOCUMENTADA (com o motivo de cada uma) em liquid-glass-excecoes.ts, compartilhada com o E2E de botões. */
const FORA_DE_ESCOPO = new Set(EXCECOES_VIDRO.map((e) => e.classe))

function arquivos(dir: string): string[] {
  return readdirSync(dir).flatMap((n) => {
    const p = path.join(dir, n)
    return statSync(p).isDirectory() ? arquivos(p) : /\.tsx$/.test(n) && !/\.test\.tsx$/.test(n) ? [p] : []
  })
}

/**
 * Atributos de cada `<button ...>` do arquivo. Percorre a tag respeitando chaves `{...}` e aspas: o `>` de uma arrow function (`onClick={() => ...}`) NÃO encerra a tag.
 * (Uma regex `[^>]*?` cortava a tag no primeiro `=>` e deixava de ver a `className` que viesse depois do manipulador.)
 */
export function atributosDosBotoes(fonte: string): string[] {
  const achados: string[] = []
  for (const m of fonte.matchAll(/<button\b/g)) {
    const inicio = (m.index ?? 0) + m[0].length
    let i = inicio
    let profundidade = 0
    let aspas = ''
    for (; i < fonte.length; i++) {
      const c = fonte[i]!
      if (aspas) {
        if (c === aspas && fonte[i - 1] !== '\\') aspas = ''
        continue
      }
      if (c === '"' || c === "'" || c === '`') { aspas = c; continue }
      if (c === '{') profundidade++
      else if (c === '}') profundidade--
      else if (c === '>' && profundidade === 0 && fonte[i - 1] !== '=') break
    }
    achados.push(fonte.slice(inicio, i))
  }
  return achados
}

/** Classes literais do atributo `className` (partes interpoladas `${...}` ignoradas); `null` se não há `className` literal. */
function classesDe(atributos: string): string[] | null {
  const cls = /className=(?:"([^"]*)"|\{`([^`]*)`\}|\{'([^']*)'\})/.exec(atributos)
  if (!cls) return null
  return (cls[1] ?? cls[2] ?? cls[3] ?? '').replace(/\$\{[^}]*\}/g, ' ').split(/\s+/).filter(Boolean)
}

describe('Liquid Glass — todas as classes de botão estão cobertas', () => {
  it('nenhuma classe de <button> fica fora de liquid-glass.css', () => {
    const descobertas: string[] = []
    const semClasse: string[] = []
    for (const f of arquivos(RAIZ)) {
      for (const atributos of atributosDosBotoes(readFileSync(f, 'utf8'))) {
        const tokens = classesDe(atributos)
        if (!tokens || tokens.length === 0) { semClasse.push(path.relative(RAIZ, f)); continue } // sem classe (ou 100% dinâmica): estilizado pelo contêiner
        const coberto = tokens.some((t) => FORA_DE_ESCOPO.has(t) || css.includes(`.${t}`))
        if (!coberto) descobertas.push(`${path.relative(RAIZ, f)}: ${tokens.join(' ')}`)
      }
    }
    expect(descobertas).toEqual([])
    expect(semClasse.length).toBeGreaterThanOrEqual(0) // informativo: validados pela varredura E2E por contêiner
  })

  it('o leitor de tags enxerga a className que vem DEPOIS de uma arrow function (o `>` de `=>` não encerra a tag)', () => {
    const atributos = atributosDosBotoes(`<button type="button" onClick={() => fazer()} className="meu-botao outro">x</button>`)
    expect(atributos).toHaveLength(1)
    expect(classesDe(atributos[0]!)).toEqual(['meu-botao', 'outro'])
  })

  it('toda exceção documentada tem motivo e é a classe de algum <button> real (sem exceção morta, sem casamento por substring)', () => {
    const classesDeBotoes = new Set<string>()
    const fontesComBotao: string[] = []
    for (const f of arquivos(RAIZ)) {
      const fonte = readFileSync(f, 'utf8')
      const botoes = atributosDosBotoes(fonte)
      if (botoes.length) fontesComBotao.push(fonte)
      for (const atributos of botoes) for (const t of classesDe(atributos) ?? []) classesDeBotoes.add(t)
    }
    const palavra = (classe: string) => new RegExp(String.raw`(?<![\w-])` + classe.replace(/[-/\^$*+?.()|[\]{}]/g, String.raw`\$&`) + String.raw`(?![\w-])`)
    for (const e of EXCECOES_VIDRO) {
      expect(e.motivo.length, `${e.classe}: motivo`).toBeGreaterThan(20)
      // classe literal num <button>; ou, quando a className é calculada numa variável (ex.: `const classe = ...`), a classe como palavra inteira num arquivo que tem <button>
      const existe = classesDeBotoes.has(e.classe) || fontesComBotao.some((fonte) => palavra(e.classe).test(fonte))
      expect(existe, `${e.classe}: exceção sem nenhum <button> que a use`).toBe(true)
    }
  })

  it('abas e alternadores da Central e do Fluxo de Renda levam vidro (não são exceção)', () => {
    for (const classe of ['pc-aba', 'fluxo-chip', 'pc-seg']) {
      expect(EXCECOES_VIDRO.some((e) => e.classe === classe), `${classe} não deve ser exceção`).toBe(false)
      expect(css.includes(`.${classe}`), `${classe} precisa estar em liquid-glass.css`).toBe(true)
    }
  })

  it('a camada é a última folha importada, não cria wrappers e respeita movimento reduzido', () => {
    const main = readFileSync(path.join(RAIZ, 'main.tsx'), 'utf8')
    const imports = [...main.matchAll(/^import '(.+\.css)'/gm)].map((m) => m[1])
    expect(imports.at(-1)).toBe('./liquid-glass.css')
    expect(css).toContain('prefers-reduced-motion: reduce')
    expect(css).not.toMatch(/::before|::after/) // nenhum elemento decorativo
    expect(css).not.toMatch(/pointer-events\s*:\s*none/)
    expect(css).not.toMatch(/url\(#/) // sem filtro SVG repetido por botão
  })
})
