import { describe, expect, it } from 'vitest'
import { readdirSync, readFileSync, statSync } from 'node:fs'
import path from 'node:path'

/**
 * Trava de arquitetura da exclusão lógica de documento: toda leitura em LISTA/AGREGADO de `entidade_definitiva` (ou dos processamentos
 * de um documento) precisa ignorar o que foi excluído. Uma consulta nova que esqueça o filtro faria a fatura excluída voltar aos totais.
 * Leituras POR ID (já filtradas por quem chamou), ferramentas de manutenção em cópia e escritas ficam fora, de forma explícita e revisável.
 */
const RAIZ = path.resolve(process.cwd(), 'app')

function arquivos(dir: string, saida: string[] = []): string[] {
  for (const nome of readdirSync(dir)) {
    const p = path.join(dir, nome)
    if (statSync(p).isDirectory()) {
      if (nome === 'renderer' || nome === 'node_modules') continue
      arquivos(p, saida)
    } else if (p.endsWith('.ts') && !p.endsWith('.test.ts')) saida.push(p)
  }
  return saida
}

/** Cada ocorrência de `selectFrom('<tabela>` vira o trecho até o próximo `.execute`. */
function consultas(texto: string, tabela: string): { linha: number; trecho: string }[] {
  const resultado: { linha: number; trecho: string }[] = []
  const re = new RegExp(`selectFrom\\('${tabela}[ ']`, 'g')
  let m: RegExpExecArray | null
  while ((m = re.exec(texto)) !== null) {
    const resto = texto.slice(m.index)
    const fim = resto.search(/\.execute(TakeFirst(OrThrow)?)?\(/)
    resultado.push({ linha: texto.slice(0, m.index).split('\n').length, trecho: resto.slice(0, fim === -1 ? 1500 : fim + 40) })
  }
  return resultado
}

const FERRAMENTAS_EM_COPIA = /em-copia|reparar-subconjunto|migrations\.ts|schema\.ts|repositorio-exclusao-documento\.ts/
const POR_ID = /\.where\('(ed\.)?id', '(=|in)'|\.where\('item_proposto_id', '='|\.where\('ed\.item_proposto_id', '='/

describe('exclusão lógica — toda leitura em lista/agregado ignora o excluído', () => {
  it('selectFrom(entidade_definitiva) sem filtro de exclusão só aparece em leitura por id ou em conjuntos explicitamente permitidos', () => {
    const sem: string[] = []
    for (const arquivo of arquivos(RAIZ)) {
      if (FERRAMENTAS_EM_COPIA.test(arquivo)) continue
      const texto = readFileSync(arquivo, 'utf8')
      for (const c of consultas(texto, 'entidade_definitiva')) {
        const filtrada = /excluida_em|excluido_em/.test(c.trecho)
        if (filtrada || POR_ID.test(c.trecho)) continue
        sem.push(`${path.relative(process.cwd(), arquivo)}:${c.linha}`)
      }
    }
    // Permitidos, revisados: o conjunto de itens JÁ PROMOVIDOS é justamente o que impede reavaliar um item cuja entidade foi excluída (repositorio-promocao).
    const PERMITIDOS = ['app\\persistence\\repositorio-promocao.ts', 'app/persistence/repositorio-promocao.ts']
    expect(sem.filter((s) => !PERMITIDOS.some((p) => s.startsWith(p)))).toEqual([])
  })

  it('selectFrom(documento_processamento) em lista sem filtro de exclusão só aparece em leitura por documento/id explícito', () => {
    const sem: string[] = []
    for (const arquivo of arquivos(RAIZ)) {
      if (FERRAMENTAS_EM_COPIA.test(arquivo)) continue
      const texto = readFileSync(arquivo, 'utf8')
      for (const c of consultas(texto, 'documento_processamento')) {
        if (/excluido_em/.test(c.trecho)) continue
        // Subconsultas `d2` comparam VERSÕES do mesmo documento (BTG/extrato, fora do escopo de exclusão); a busca da corrida de UNIQUE usa a versão positiva
        // atual (a chave liberada pela exclusão é negativa); o OCR-assistido é bloqueado na prévia (`ocr-assistido`).
        if (/documento_processamento as d2'/.test(c.trecho) || /processamento_versao', '=', versao/.test(c.trecho) || /repositorio-ocr-assistido|repositorio-retorno-fundos/.test(arquivo)) continue
        sem.push(`${path.relative(process.cwd(), arquivo)}:${c.linha}`)
      }
    }
    expect(sem).toEqual([])
  })
})
