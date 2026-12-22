import { describe, expect, it } from 'vitest'
import { normalizarPalavraChave, reconciliarRegras, type EntradaTaxonomia } from '../../../app/domain/taxonomia.js'

const TAXONOMIA_SINTETICA: EntradaTaxonomia[] = [
  { categoria: 'Alimentação', subcategoria: 'Restaurante' },
  { categoria: 'Alimentação', subcategoria: 'Feira' },
  { categoria: 'Transporte', subcategoria: 'Gasolina' }
]

describe('taxonomia — normalização de palavra-chave', () => {
  it('trima e coloca em minúsculo, sem outra transformação', () => {
    expect(normalizarPalavraChave('  Uber Eats  ')).toBe('uber eats')
  })

  it('correção pós-demo (auditoria TIM): colapsa espaços internos múltiplos em um só', () => {
    expect(normalizarPalavraChave('PIX ENVIADO                        Tim S A')).toBe('pix enviado tim s a')
  })
})

describe('taxonomia — reconciliarRegras (F3-E §2/§3, determinístico, sem fuzzy)', () => {
  it('regra ativa válida: par categoria/subcategoria existe literalmente no Plano', () => {
    const [regra] = reconciliarRegras([{ palavraChave: 'ifood', categoria: 'Alimentação', subcategoria: 'Restaurante' }], TAXONOMIA_SINTETICA)
    expect(regra).toEqual({
      chaveNormalizada: 'ifood',
      palavraChave: 'ifood',
      categoria: 'Alimentação',
      subcategoria: 'Restaurante',
      estado: 'ativa',
      motivoRevisao: null
    })
  })

  it('regra fora da taxonomia: categoria inteira não existe no Plano', () => {
    const [regra] = reconciliarRegras(
      [{ palavraChave: 'xyz', categoria: 'Categoria Inexistente', subcategoria: 'Qualquer' }],
      TAXONOMIA_SINTETICA
    )
    expect(regra!.estado).toBe('necessita_revisao')
    expect(regra!.motivoRevisao).toBe('categoria_fora_do_plano')
  })

  it('divergência: categoria existe mas o par categoria/subcategoria não (grafia/categoria errada)', () => {
    const [regra] = reconciliarRegras(
      [{ palavraChave: 'estacionamento x', categoria: 'Alimentação', subcategoria: 'Estacionamento' }],
      TAXONOMIA_SINTETICA
    )
    expect(regra!.estado).toBe('necessita_revisao')
    expect(regra!.motivoRevisao).toBe('subcategoria_fora_do_plano')
  })

  it('placeholder humano ("Analisar") nunca vira regra ativa, mesmo com categoria válida', () => {
    const [regra] = reconciliarRegras([{ palavraChave: 'desconhecido', categoria: 'Alimentação', subcategoria: 'Analisar' }], TAXONOMIA_SINTETICA)
    expect(regra!.estado).toBe('necessita_revisao')
    expect(regra!.motivoRevisao).toBe('placeholder')
  })

  it('placeholder é detectado sem diferenciar maiúsculo/minúsculo nem espaço nas bordas', () => {
    const [regra] = reconciliarRegras([{ palavraChave: 'x', categoria: '  ANALISAR  ', subcategoria: 'Feira' }], TAXONOMIA_SINTETICA)
    expect(regra!.motivoRevisao).toBe('placeholder')
  })

  it('conflito: mesma palavra-chave normalizada aponta para alvos distintos entre regras ativas', () => {
    const reconciliadas = reconciliarRegras(
      [
        { palavraChave: 'posto', categoria: 'Transporte', subcategoria: 'Gasolina' },
        { palavraChave: 'POSTO', categoria: 'Alimentação', subcategoria: 'Feira' }
      ],
      TAXONOMIA_SINTETICA
    )
    expect(reconciliadas).toHaveLength(2)
    for (const regra of reconciliadas) {
      expect(regra.estado).toBe('necessita_revisao')
      expect(regra.motivoRevisao).toBe('keyword_conflitante')
    }
  })

  it('mesma palavra-chave apontando para o MESMO alvo em duas linhas não é conflito, só idempotência', () => {
    const reconciliadas = reconciliarRegras(
      [
        { palavraChave: 'ifood', categoria: 'Alimentação', subcategoria: 'Restaurante' },
        { palavraChave: 'ifood', categoria: 'Alimentação', subcategoria: 'Restaurante' }
      ],
      TAXONOMIA_SINTETICA
    )
    expect(reconciliadas).toHaveLength(1)
    expect(reconciliadas[0]!.estado).toBe('ativa')
  })

  it('linhas exatamente duplicadas (mesma chave normalizada + mesmo alvo, grafia de palavra-chave diferente) colapsam em uma só', () => {
    const reconciliadas = reconciliarRegras(
      [
        { palavraChave: 'Bobs', categoria: 'Alimentação', subcategoria: 'Restaurante' },
        { palavraChave: 'bobs', categoria: 'Alimentação', subcategoria: 'Restaurante' }
      ],
      TAXONOMIA_SINTETICA
    )
    expect(reconciliadas).toHaveLength(1)
  })

  it('correção pós-demo: keyword curta (nome de contraparte) NA LISTA de contrapartes sensíveis, substring de outra keyword ativa com alvo diferente, vira contraparte_divergente (nunca decide por maioria)', () => {
    const reconciliadas = reconciliarRegras(
      [
        // Regra "bare name" (curta) — normalmente casaria com QUALQUER texto que mencione a contraparte.
        { palavraChave: 'Fulano De Tal', categoria: 'Alimentação', subcategoria: 'Restaurante' },
        // Histórico com a MESMA contraparte, mas texto mais longo (com meio observado) e finalidade
        // real diferente — mesmo que ocorra só uma vez, a maioria nunca decide sozinha (~C4).
        { palavraChave: 'PIX ENVIADO Fulano De Tal', categoria: 'Transporte', subcategoria: 'Gasolina' }
      ],
      TAXONOMIA_SINTETICA,
      ['fulano de tal']
    )
    for (const regra of reconciliadas) {
      expect(regra.estado).toBe('necessita_revisao')
      expect(regra.motivoRevisao).toBe('contraparte_divergente')
    }
  })

  it('regressão corrigida: keyword curta FORA da lista de contrapartes sensíveis (ex.: nome de merchant) nunca vira contraparte_divergente só por substring com o histórico', () => {
    const reconciliadas = reconciliarRegras(
      [
        { palavraChave: 'uber', categoria: 'Transporte', subcategoria: 'Gasolina' },
        { palavraChave: '19/10 uber trip', categoria: 'Alimentação', subcategoria: 'Restaurante' }
      ],
      TAXONOMIA_SINTETICA
      // sem contrapartesSensiveis — "uber" nunca deve ser tratado como o padrão "nome de contraparte isolado".
    )
    const uber = reconciliadas.find((r) => r.chaveNormalizada === 'uber')!
    expect(uber.estado).toBe('ativa')
    expect(uber.motivoRevisao).toBeNull()
  })

  it('correção pós-demo: keyword curta que é substring de outra, mas os alvos COINCIDEM, permanece ativa (nenhuma divergência real)', () => {
    const reconciliadas = reconciliarRegras(
      [
        { palavraChave: 'Fulano De Tal', categoria: 'Transporte', subcategoria: 'Gasolina' },
        { palavraChave: 'PIX ENVIADO Fulano De Tal', categoria: 'Transporte', subcategoria: 'Gasolina' }
      ],
      TAXONOMIA_SINTETICA,
      ['fulano de tal']
    )
    for (const regra of reconciliadas) {
      expect(regra.estado).toBe('ativa')
      expect(regra.motivoRevisao).toBeNull()
    }
  })

  it('uma regra necessita_revisao (ex.: placeholder) não conta como alvo para detecção de conflito de outra regra ativa com a mesma chave', () => {
    const reconciliadas = reconciliarRegras(
      [
        { palavraChave: 'x', categoria: 'Alimentação', subcategoria: 'Restaurante' },
        { palavraChave: 'x', categoria: 'Alimentação', subcategoria: 'Analisar' }
      ],
      TAXONOMIA_SINTETICA
    )
    const ativa = reconciliadas.find((r) => r.subcategoria === 'Restaurante')!
    const placeholder = reconciliadas.find((r) => r.subcategoria === 'Analisar')!
    expect(ativa.estado).toBe('ativa')
    expect(placeholder.motivoRevisao).toBe('placeholder')
  })
})
