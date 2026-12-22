import { ehPalavraGenerica } from './base-conhecimento.js'
import { CLASSES_COMERCIANTE } from './classes-comerciante.js'
import { SUFIXO_PLANO } from './chave-historico.js'
import { normalizarPalavraChave } from './taxonomia.js'

/**
 * Força da evidência de uma correspondência de texto. O casador encontra a chave em qualquer ponto do texto; aqui se decide se essa
 * coincidência basta para classificar SOZINHA. Só pode REPROVAR: nunca escolhe nem troca uma categoria — o que não passa vai para revisão humana.
 *
 * Um limite de palavra puro não serve (medido na base do usuário): perderia nomes colados e cortados pelo banco que são legítimos ("restaurantebarra", "anuidade diferenci…") e
 * aceitaria coincidências por palavra inteira ("boa visao"). O critério é a estrutura da chave e o que a PRÓPRIA base do usuário atesta sobre ela. Puro: sem banco, sem log, sem
 * lista de exceções por estabelecimento.
 */
export interface RegraParaEvidencia {
  chaveNormalizada: string
  categoria: string
  subcategoria: string
  classe?: boolean
  decisaoAprovada?: boolean
}

export interface ContextoEvidencia {
  /** Todas as regras de texto conhecidas (ativas e em revisão): atestam como a chave aparece no vocabulário do usuário. Nunca decidem. */
  conhecidas: readonly RegraParaEvidencia[]
  /** O destino tira a compra das despesas (investimento/aporte): exige evidência mais forte. */
  investimento: boolean
}

/** Um termo curto dentro de outra palavra é acaso com facilidade; a partir daqui o termo de classe colado identifica o ramo ("reidascoxinhas", "raiadrogasil"). */
export const MIN_TERMO_COLADO = 7
/** Mínimo de letras/dígitos de uma chave de várias palavras para aceitar que o documento continue a última palavra (chave gravada já cortada pelo banco). */
export const MIN_CHAVE_CORTADA = 10
/** Largura do nome na fatura Santander: chave desse tamanho foi gravada já cortada. Em investimento só ela pode continuar a última palavra. */
export const LARGURA_NOME_CORTADO = 22
/** Comerciantes distintos do mesmo destino que provam que a palavra é um qualificador genérico do usuário ("mundial park", "power park"). */
export const MIN_QUALIFICADOS = 2

const AN = /[\p{L}\p{N}]/u
const DIGITO = /\p{N}/u
const compacto = (t: string) => t.normalize('NFD').toLowerCase().replace(/[^a-z0-9]/g, '')
const palavras = (t: string) => t.split(/[^\p{L}\p{N}]+/u).filter((p) => p !== '')
const semPlano = (t: string) => t.replace(SUFIXO_PLANO, '')
const mesmoAlvo = (a: RegraParaEvidencia, b: RegraParaEvidencia) => a.categoria === b.categoria && a.subcategoria === b.subcategoria

const VOCABULARIO_CLASSES: ReadonlySet<string> = new Set(CLASSES_COMERCIANTE.flatMap((c) => c.termos.map(normalizarPalavraChave)))

/** Há fronteira entre dois caracteres vizinhos: um não é letra/dígito, ou a letra encosta num dígito ("santo10/10"). */
const fronteira = (a: string | undefined, b: string | undefined) => a === undefined || b === undefined || !AN.test(a) || !AN.test(b) || DIGITO.test(a) !== DIGITO.test(b)

interface Encaixe {
  esquerda: boolean
  direita: boolean
}

function encaixes(texto: string, chave: string): Encaixe[] {
  const saida: Encaixe[] = []
  for (let p = texto.indexOf(chave); p >= 0; p = texto.indexOf(chave, p + 1)) {
    const fim = p + chave.length
    saida.push({ esquerda: fronteira(texto[p - 1], chave[0]), direita: fronteira(chave[chave.length - 1], texto[fim]) })
  }
  return saida
}

/** Nome sem plano, sem parcela e sem número de loja no fim. */
const nucleo = (texto: string) =>
  semPlano(texto)
    .replace(/(?:\s*\d{1,2}\/\d{1,2}|[\s*#-]+\d+)+$/, '')
    .trim()
/** Prefixo de adquirente/intermediador ("pg *", "nve*") não faz parte do nome. */
const semAdquirente = (texto: string) => texto.replace(/^[\p{L}\p{N}]{1,8}\s?\*\s*/u, '')

/** Palavras do nome sem o vocabulário de operação bancária do começo ("pagamento de boleto outros bancos …"). */
function palavrasDoNome(texto: string): string[] {
  const p = palavras(texto)
  let i = 0
  while (i < p.length - 1 && ehPalavraGenerica(p[i]!)) i++
  return p.slice(i)
}

/** Outra chave do MESMO destino, mais específica, que contém esta e está no texto. */
function corroborada(texto: string, regra: RegraParaEvidencia, conhecidas: readonly RegraParaEvidencia[]): boolean {
  const alvo = compacto(texto)
  const chave = compacto(semPlano(regra.chaveNormalizada))
  return conhecidas.some((r) => {
    if (!mesmoAlvo(r, regra)) return false
    const k = compacto(semPlano(r.chaveNormalizada))
    return k.length > chave.length && k.length >= MIN_TERMO_COLADO && k.includes(chave) && alvo.includes(k)
  })
}

/** Como a base usa a palavra em nomes do mesmo destino: começo do nome, ou qualificador de quantos comerciantes diferentes. */
function usoNaBase(palavra: string, regra: RegraParaEvidencia, conhecidas: readonly RegraParaEvidencia[]): { comoInicio: boolean; qualificados: number } {
  let comoInicio = false
  const primeiros = new Set<string>()
  for (const r of conhecidas) {
    if (!mesmoAlvo(r, regra)) continue
    const p = palavrasDoNome(semPlano(r.chaveNormalizada))
    // plural simples conta como a mesma palavra ("de boa gelatos"), como na forma gráfica da base
    if (p.length < 2 || !p.some((x) => x === palavra || x === palavra + 's')) continue
    if (p[0] === palavra) comoInicio = true
    else primeiros.add(p[0]!)
  }
  return { comoInicio, qualificados: primeiros.size }
}

/** A grafia compacta está no texto começando e terminando em fronteira de palavra ("livelo s.a." × "livelo s a"), nunca no meio de outra palavra. */
function compactoAlinhado(texto: string, chaveCompacta: string): boolean {
  const p = palavras(texto).map(compacto)
  for (let i = 0; i < p.length; i++) {
    let soma = ''
    for (let j = i; j < p.length && soma.length < chaveCompacta.length; j++) {
      soma += p[j]!
      if (soma === chaveCompacta) return true
    }
  }
  return false
}

/** A coincidência desta regra com o texto basta para decidir sozinha? `false` → revisão. */
export function evidenciaSuficiente(textoNormalizado: string, regra: RegraParaEvidencia, ctx: ContextoEvidencia): boolean {
  const texto = semPlano(textoNormalizado)
  const chave = semPlano(regra.chaveNormalizada)
  if (chave === '') return false
  const nome = nucleo(texto)
  if (texto === chave || (compacto(chave) !== '' && compacto(nome) === compacto(chave))) return true

  const onde = encaixes(texto, chave)
  const inteira = onde.some((e) => e.esquerda && e.direita)
  const continuada = onde.some((e) => e.esquerda)
  const partes = palavras(chave)
  const tamanho = compacto(chave).length

  // Decisão aprovada: o chamador só a reavalia quando leva a investimento. Vale como nome inteiro, como chave gravada já cortada, ou na mesma grafia sem pontuação alinhada ao nome.
  if (regra.decisaoAprovada === true) {
    if (inteira || (continuada && chave.length >= LARGURA_NOME_CORTADO)) return true
    return onde.length === 0 && compactoAlinhado(texto, compacto(chave))
  }

  if (partes.length > 1) {
    if (inteira) return true
    const chaveCortada = continuada && tamanho >= MIN_CHAVE_CORTADA && (!ctx.investimento || chave.length >= LARGURA_NOME_CORTADO)
    return chaveCortada || (regra.classe !== true && corroborada(texto, regra, ctx.conhecidas))
  }

  if (regra.classe === true) return inteira || (onde.length > 0 && tamanho >= MIN_TERMO_COLADO)

  // Chave de UMA palavra.
  if (corroborada(texto, regra, ctx.conhecidas)) return true
  if (ctx.investimento) return false
  const deClasse = VOCABULARIO_CLASSES.has(chave)
  if (!inteira) return deClasse && tamanho >= MIN_TERMO_COLADO && onde.length > 0
  if (deClasse) return true
  const palavra = partes[0] ?? chave
  const uso = usoNaBase(palavra, regra, ctx.conhecidas)
  const qualificador = uso.qualificados >= MIN_QUALIFICADOS
  const comeca = [texto, semAdquirente(texto)].some((t) => {
    const p = palavrasDoNome(t)[0] ?? ''
    return p === palavra || (p.startsWith(palavra) && /^\p{N}/u.test(p.slice(palavra.length)))
  })
  // Palavra que a base só conhece como qualificador ("… park") não identifica um comerciante que COMEÇA por ela.
  if (comeca) return !qualificador || uso.comoInicio
  const nomes = palavrasDoNome(nome)
  return qualificador && nomes[nomes.length - 1] === palavra
}
