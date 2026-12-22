import { describe, expect, it } from 'vitest'
import { readdirSync, readFileSync } from 'node:fs'
import path from 'node:path'
import { parse } from '@babel/parser'

/**
 * F9 (U1) — glossário do texto visível. O Aureon é um app de organização financeira pessoal, não um sistema contábil: a tela não usa o jargão
 * interno. Esta guarda varre o que a pessoa LÊ no renderer (texto JSX, aria-label/title/placeholder/alt e frases em literais) e falha com a lista de ocorrências.
 *
 * Termos → o que dizer:
 *  retida → "com partes para conferir" · competência → "mês" · vigência/vigente → "versão em uso" · equivalência/reapresentação → "mesmo documento enviado de novo"
 *  reconciliação/conciliação → "conferência" · promoção → (nunca exibido) · Tipo Econômico → "Tipo de movimentação" · escopo → "o que o documento cobre"
 *  candidato → "possível correspondência" · snapshot → "versão do documento" · hash/item proposto/registro extraído → (nunca exibidos)
 */
const RAIZ = path.resolve(process.cwd(), 'app/renderer/src')

const PROIBIDOS: ReadonlyArray<{ termo: string; regex: RegExp }> = [
  { termo: 'retida', regex: /\bretid[ao]s?\b/i },
  { termo: 'competência', regex: /compet[êe]ncias?/i },
  { termo: 'vigência', regex: /vig[êe]ncia/i },
  { termo: 'vigente', regex: /\bvigentes?\b/i },
  { termo: 'equivalência', regex: /equival[êe]ncia/i },
  { termo: 'reapresentação', regex: /reapresenta/i },
  { termo: 'reconciliação', regex: /reconcilia/i },
  { termo: 'conciliação', regex: /concilia/i },
  { termo: 'promoção', regex: /promo[çc][ãa]o/i },
  { termo: 'Tipo Econômico', regex: /tipo econ[ôo]mico/i },
  { termo: '"não o usa"', regex: /n[ãa]o o usa/i },
  { termo: 'candidato', regex: /\bcandidat[oa]s?\b/i },
  { termo: 'item proposto', regex: /item proposto/i },
  { termo: 'registro extraído', regex: /registro extra[ií]do/i },
  { termo: 'escopo', regex: /\bescopo\b/i },
  { termo: 'snapshot', regex: /\bsnapshot/i },
  { termo: 'hash', regex: /\bhash\b/i }
]

/** Arquivos que não são texto para a pessoa (shaders GLSL etc.). */
const IGNORAR = new Set<string>()
/** Atributos JSX que NÃO são texto lido pela pessoa (identificadores, classes, estados); qualquer outro (rotulo, titulo, contexto, ...) pode ser. */
function atributoTecnico(nome: string): boolean {
  return /^(data-|aria-(live|hidden|describedby|labelledby|controls|current|pressed|expanded|haspopup|selected|checked|modal))/.test(nome) || /^(className|id|key|type|name|role|htmlFor|href|src|rel|target|style|ref|tabIndex|d|viewBox|fill|stroke|width|height)$/.test(nome) || /(testid|Id|Ref|Key|Class|Style|variant|tipo|estado|modo|nivel|fonte|tom|kind|size)$/i.test(nome)
}

function arquivos(dir: string, acc: string[] = []): string[] {
  for (const e of readdirSync(dir, { withFileTypes: true })) {
    const p = path.join(dir, e.name)
    if (e.isDirectory()) arquivos(p, acc)
    else if (/\.tsx?$/.test(e.name) && !/\.test\.tsx?$/.test(e.name) && !/\.d\.ts$/.test(e.name)) acc.push(p)
  }
  return acc
}

interface No {
  type: string
  loc?: { start: { line: number } }
  value?: unknown
  name?: { name?: string }
  quasis?: Array<{ value: { cooked?: string | null; raw: string } }>
  [chave: string]: unknown
}

export interface Ocorrencia {
  arquivo: string
  linha: number
  termo: string
  texto: string
}

export function ocorrencias(): Ocorrencia[] {
  const achados: Ocorrencia[] = []
  for (const f of arquivos(RAIZ)) {
    const rel = path.relative(RAIZ, f).replace(/\\/g, '/')
    if (IGNORAR.has(rel)) continue
    const ast = parse(readFileSync(f, 'utf8'), { sourceType: 'module', plugins: ['typescript', 'jsx'], errorRecovery: true })
    const ver = (texto: string, no: No) => {
      const t = texto.replace(/\s+/g, ' ').trim()
      if (t === '') return
      const proibido = PROIBIDOS.find((p) => p.regex.test(t))
      if (proibido) achados.push({ arquivo: rel, linha: no.loc?.start.line ?? 0, termo: proibido.termo, texto: t.slice(0, 100) })
    }
    const percorrer = (no: No | null, ancestrais: No[]) => {
      if (!no || typeof no.type !== 'string') return
      const pai = ancestrais[ancestrais.length - 1]
      // Literais dentro de atributos JSX que não são texto (data-testid, className, ...) não são lidos pela pessoa.
      const dentroDeAtributoInvisivel = ancestrais.some((a) => a.type === 'JSXAttribute' && atributoTecnico(String(a.name?.name)))
      if (no.type === 'JSXText') ver(String(no.value), no)
      else if (no.type === 'StringLiteral' && pai && !['ImportDeclaration', 'ExportNamedDeclaration', 'ExportAllDeclaration'].includes(pai.type) && !dentroDeAtributoInvisivel) {
        if (/\s/.test(String(no.value))) ver(String(no.value), no)
      } else if (no.type === 'TemplateLiteral' && !dentroDeAtributoInvisivel) {
        const texto = (no.quasis ?? []).map((q) => q.value.cooked ?? q.value.raw).join(' ')
        if (/\s/.test(texto.trim())) ver(texto, no)
      }
      for (const chave of Object.keys(no)) {
        if (['loc', 'start', 'end', 'leadingComments', 'trailingComments', 'innerComments'].includes(chave)) continue
        const v = no[chave]
        if (Array.isArray(v)) for (const c of v) percorrer(c as No, [...ancestrais, no])
        else if (v && typeof v === 'object' && typeof (v as No).type === 'string') percorrer(v as No, [...ancestrais, no])
      }
    }
    percorrer(ast.program as unknown as No, [])
  }
  return achados
}

/**
 * Mensagens que a camada de aplicação devolve para a tela (`mensagem`, `titulo`, `detalhe`, `porQue`, `seusDados`, `proximoPasso`): também são lidas pela pessoa.
 * Logs ([aureon]) e erros internos não entram.
 */
const CHAVES_DE_MENSAGEM = new Set(['mensagem', 'titulo', 'detalhe', 'porQue', 'seusDados', 'proximoPasso'])
function mensagensDaAplicacao(): Ocorrencia[] {
  const raiz = path.resolve(process.cwd(), 'app/application')
  const achados: Ocorrencia[] = []
  for (const f of arquivos(raiz)) {
    const rel = `application/${path.relative(raiz, f).replace(/\\/g, '/')}`
    const ast = parse(readFileSync(f, 'utf8'), { sourceType: 'module', plugins: ['typescript'], errorRecovery: true })
    const percorrer = (no: No | null) => {
      if (!no || typeof no.type !== 'string') return
      if (no.type === 'ObjectProperty') {
        const chave = (no.key as No | undefined)
        const nome = chave && (chave.type === 'Identifier' ? String(chave['name']) : String(chave['value']))
        const valor = no.value as No | undefined
        if (valor && nome && CHAVES_DE_MENSAGEM.has(nome)) {
          const textos: string[] = valor.type === 'StringLiteral' ? [String(valor.value)] : valor.type === 'TemplateLiteral' ? (valor.quasis ?? []).map((q) => q.value.cooked ?? q.value.raw) : []
          const texto = textos.join(' ').replace(/\s+/g, ' ').trim()
          const proibido = PROIBIDOS.find((p) => p.regex.test(texto))
          if (proibido) achados.push({ arquivo: rel, linha: valor.loc?.start.line ?? 0, termo: proibido.termo, texto: texto.slice(0, 100) })
        }
      }
      for (const chave of Object.keys(no)) {
        if (['loc', 'start', 'end', 'leadingComments', 'trailingComments', 'innerComments'].includes(chave)) continue
        const v = no[chave]
        if (Array.isArray(v)) for (const c of v) percorrer(c as No)
        else if (v && typeof v === 'object' && typeof (v as No).type === 'string') percorrer(v as No)
      }
    }
    percorrer(ast.program as unknown as No)
  }
  return achados
}

describe('glossário do texto visível (F9/U1)', () => {
  it('nenhum texto lido pela pessoa usa o jargão interno', () => {
    const achados = ocorrencias()
    const resumo = achados.map((a) => `${a.arquivo}:${a.linha} [${a.termo}] ${a.texto}`)
    expect(resumo).toEqual([])
  })

  it('as mensagens que a aplicação devolve para a tela também não usam o jargão', () => {
    const resumo = mensagensDaAplicacao().map((a) => `${a.arquivo}:${a.linha} [${a.termo}] ${a.texto}`)
    expect(resumo).toEqual([])
  })
})
