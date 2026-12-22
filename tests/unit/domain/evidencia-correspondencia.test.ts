import { describe, expect, it } from 'vitest'
import { encontrarCorrespondenciaSeletiva, type RegraCandidata, type RegraEmRevisaoCandidata } from '../../../app/domain/correspondencia-seletiva.js'
import { evidenciaSuficiente, type RegraParaEvidencia } from '../../../app/domain/evidencia-correspondencia.js'

/** Coincidência frágil de trecho não classifica sozinha. Nomes e chaves inventados. */
let id = 0
const regra = (chave: string, categoria = 'Casa', subcategoria = 'Diversos', extra: Partial<RegraCandidata> = {}): RegraCandidata => ({ id: ++id, chaveNormalizada: chave, categoria, subcategoria, versao: 1, origem: 'base', ...extra })
const aprovada = (chave: string, categoria: string) => regra(chave, categoria, 'Destino', { decisaoAprovada: true })
const emRevisao = (chave: string, categoria = 'Casa', subcategoria = 'Diversos'): RegraEmRevisaoCandidata => ({ id: ++id, chaveNormalizada: chave, categoria, subcategoria, motivos: ['suporte_insuficiente'], origem: 'base' })
const OP = { especificaPrevalece: true, exigirEvidencia: true, ehInvestimento: (c: string) => c === 'Investimento' }
const casar = (texto: string, ativas: RegraCandidata[], rev: RegraEmRevisaoCandidata[] = []) => encontrarCorrespondenciaSeletiva(texto, 'saida', ativas, rev, OP).tipo
const suficiente = (texto: string, chave: string, conhecidas: RegraParaEvidencia[] = [], investimento = false) => evidenciaSuficiente(texto, { chaveNormalizada: chave, categoria: 'Casa', subcategoria: 'Diversos' }, { conhecidas, investimento })

describe('Chave de uma palavra', () => {
  it('reproduz o defeito sem a exigência e o elimina com ela', () => {
    const r = [regra('zelta')]
    for (const t of ['ZELTAL DA SERRA', 'REZELTA AUTOMOTIVA', 'ANTIZELTA', 'BOA ZELTA', 'ZELTALOGIA CURSOS']) {
      expect(encontrarCorrespondenciaSeletiva(t, 'saida', r, [], { especificaPrevalece: true }).tipo, t).toBe('correspondencia_unica')
      expect(casar(t, r), t).toBe('sem_correspondencia')
    }
  })
  it('nome inteiro, começo do nome, prefixo de adquirente, número colado e parcela continuam valendo', () => {
    for (const t of ['ZELTA', 'ZELTA RECIFE', 'PG *ZELTA COMERCIO', 'ZELTA 042', 'ZELTA0228AS', 'ZELTA 02/06', 'pagamento de boleto outros bancos zelta coop']) expect(casar(t, [regra('zelta')]), t).toBe('correspondencia_unica')
  })
  it('palavra no fim só vale quando a base a usa como qualificador de 2+ comerciantes do mesmo destino', () => {
    const atestam = [emRevisao('mundial zelt'), emRevisao('power zelt')]
    expect(casar('VAGO ZELT', [regra('zelt')], atestam)).toBe('correspondencia_unica')
    expect(casar('VAGO ZELT', [regra('zelt')], atestam.slice(1))).toBe('sem_correspondencia')
    expect(casar('VAGO ZELT', [regra('zelt')], [emRevisao('mundial zelt'), emRevisao('power zelt', 'Outra')])).toBe('sem_correspondencia')
    expect(casar('PRAIA ZELT AQUARIO', [regra('zelt')], atestam)).toBe('sem_correspondencia') // no meio
    expect(casar('ZELT HOTEL', [regra('zelt')], atestam)).toBe('sem_correspondencia') // só conhecida como qualificador
    expect(casar('ZELT HOTEL', [regra('zelt')], [...atestam, emRevisao('zelt central')])).toBe('correspondencia_unica')
  })
  it('colada a outra palavra: termo de classe longo, ou outra chave do mesmo destino que está no texto', () => {
    expect(suficiente('restaurantebarra', 'restaurante')).toBe(true)
    expect(suficiente('mdabarerestaurante', 'restaurante')).toBe(true)
    expect(suficiente('zeltagracas', 'zelta', [emRevisao('zeltagracas')])).toBe(true)
    expect(suficiente('zeltamercados 01/03', 'zelta', [emRevisao('zelta mercados')])).toBe(true)
    expect(suficiente('zeltagracas', 'zelta', [emRevisao('zeltagracas', 'Outra')])).toBe(false)
  })
})

describe('Várias palavras e classe', () => {
  it('chave gravada já cortada pelo banco continua a última palavra; no meio da palavra, não', () => {
    expect(suficiente('anuidade diferenciada', 'anuidade diferenci')).toBe(true)
    expect(suficiente('nome vieira santo10/10', 'nome vieira santo')).toBe(true)
    expect(suficiente('xanuidade diferenciada', 'anuidade diferenci')).toBe(false)
    expect(suficiente('zona azulejos', 'zona azul')).toBe(false) // curta demais para ser corte
  })
  it('termo de classe colado só com 7+ letras', () => {
    const classe = (chave: string) => [regra(chave, 'Alimentação', 'Lanche', { classe: true })]
    expect(casar('REIDASCOXINHAS', classe('coxinha'))).toBe('correspondencia_unica')
    expect(casar('CULTALURAL', classe('alura'))).toBe('sem_correspondencia')
    expect(casar('ALURA CURSOS', classe('alura'))).toBe('correspondencia_unica')
  })
})

describe('Investimento exige prova mais forte', () => {
  const inv = (chave: string) => regra(chave, 'Investimento', 'Cotas')
  it('uma palavra dentro de um nome maior nunca vira investimento', () => {
    expect(casar('NOMEX KORZ', [inv('nomex')])).toBe('sem_correspondencia')
    expect(casar('NOMEX', [inv('nomex')])).toBe('correspondencia_unica')
    expect(casar('PIX ENVIADO NOMEX GLEN SILVA', [inv('nomex')], [emRevisao('pix enviado nomex glen silva', 'Investimento', 'Cotas')])).toBe('correspondencia_unica')
  })
  it('decisão aprovada de investimento não vale no meio de outra palavra; fora de investimento fica intacta', () => {
    expect(casar('FERRAZ COSMETICOS', [aprovada('ferraz cos', 'Investimento')])).toBe('sem_correspondencia')
    expect(casar('FERRAZ COS-CT RE', [aprovada('ferraz cos', 'Investimento')])).toBe('correspondencia_unica')
    expect(casar('LIVRELOVE', [aprovada('livrel', 'Investimento')])).toBe('sem_correspondencia')
    expect(casar('LIVREL S.A.', [aprovada('livrel s a', 'Investimento')])).toBe('correspondencia_unica') // mesma grafia sem pontuação
    expect(casar('ACO XY MATERIAIS DE CONSTRUCAO', [aprovada('aco xy materiais de con', 'Investimento')])).toBe('correspondencia_unica') // gravada cortada
    expect(casar('FERRAZ COSMETICOS', [aprovada('ferraz cos', 'Casa')])).toBe('correspondencia_unica')
  })
})

describe('Nunca troca nem resolve', () => {
  it('conflito continua conflito mesmo com uma regra frágil', () => {
    expect(casar('LOJA ZELTA REZELTAO', [regra('loja zelta', 'A'), regra('zeltao', 'B')])).toBe('conflito')
  })
  it('sem evidência, uma regra de outro destino não assume o lugar', () => {
    const r = [regra('rezeltal', 'A'), regra('coxinha', 'Alimentação', 'Lanche', { classe: true })]
    expect(casar('COXINHA XREZELTALX', r)).toBe('sem_correspondencia')
  })
})
