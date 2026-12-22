import { describe, expect, it } from 'vitest'
import { encontrarCorrespondenciaSeletiva, type RegraCandidata, type RegraEmRevisaoCandidata } from '../../../app/domain/correspondencia-seletiva.js'

/**
 * A mesma loja escrita com outra pontuação encontra os MESMOS conflitos (caso real: "APPLE COM/BILL", "APPLE.COM/BILL", "APPLECOMBILL" com três destinos no
 * histórico do usuário). A forma compacta só acrescenta conflito; nunca classifica sozinha. Nomes de loja sintéticos.
 */
const ativa = (id: number, chave: string, sub: string, extra: Partial<RegraCandidata> = {}): RegraCandidata => ({ id, chaveNormalizada: chave, categoria: 'Diversas', subcategoria: sub, versao: 1, ...extra })
const revisao = (id: number, chave: string, sub: string): RegraEmRevisaoCandidata => ({ id, chaveNormalizada: chave, categoria: 'Diversas', subcategoria: sub, sentido: 'saida', motivos: ['alvos_divergentes'] })

const ATIVAS = [ativa(1, 'lojax', 'Outras')]
const EM_REVISAO = [revisao(2, 'lojax com/bill', 'Presentes'), revisao(3, 'lojax com/bill', 'Produtos')]
const casar = (t: string, ativas = ATIVAS, emRev = EM_REVISAO) => encontrarCorrespondenciaSeletiva(t, 'saida', ativas, emRev, { especificaPrevalece: true })

describe('Pontuação não esconde conflito', () => {
  it('as três grafias da mesma loja ficam em conflito (nenhuma decide pela regra curta)', () => {
    for (const t of ['LOJAX COM/BILL', 'LOJAX.COM/BILL', 'LOJAXCOMBILL']) expect(casar(t).tipo, t).toBe('conflito')
  })

  it('forma compacta nunca classifica sozinha: regra ativa só pela forma compacta não decide', () => {
    expect(casar('LOJAY.COM/BILL', [ativa(9, 'lojay com/bill', 'Produtos')], [])).toEqual({ tipo: 'sem_correspondencia' })
  })

  it('regra compacta com o MESMO destino não cria conflito', () => {
    const r = casar('LOJAZ.COM/BILL', [ativa(1, 'lojaz', 'Outras'), ativa(2, 'lojaz com/bill', 'Outras')], [])
    expect(r).toMatchObject({ tipo: 'correspondencia_unica', subcategoria: 'Outras' })
  })

  it('pela forma compacta, regra concorrente com SUPORTE INSUFICIENTE não anula a classificação confiável (fica só registrada em revisão)', () => {
    const fraca: RegraEmRevisaoCandidata = { id: 5, chaveNormalizada: 'carro* trip', categoria: 'Transporte', subcategoria: 'Taxi', sentido: 'saida', motivos: ['alvos_divergentes', 'suporte_insuficiente'] }
    const r = casar('CARRO CARRO *TRIP HELP U', [ativa(1, 'carro', 'Transporte Filha')], [fraca])
    expect(r).toMatchObject({ tipo: 'correspondencia_unica', subcategoria: 'Transporte Filha' })
  })

  it('pelo texto EXATO a mesma regra fraca continua bloqueando como sempre (nada de conflito documental escondido)', () => {
    const fraca: RegraEmRevisaoCandidata = { id: 5, chaveNormalizada: 'carro* trip', categoria: 'Transporte', subcategoria: 'Taxi', sentido: 'saida', motivos: ['alvos_divergentes', 'suporte_insuficiente'] }
    expect(casar('CARRO* TRIP 123', [ativa(1, 'carro', 'Transporte Filha')], [fraca]).tipo).toBe('conflito')
  })

  it('pela forma compacta, conflito com apoio suficiente (alvos divergentes sem outro motivo) bloqueia', () => {
    expect(casar('LOJAX.COM/BILL').tipo).toBe('conflito')
  })

  it('regra ATIVA divergente pela forma compacta (evidência forte) gera conflito', () => {
    expect(casar('LOJAW.COM/BILL', [ativa(1, 'lojaw', 'Outras'), ativa(2, 'lojaw com/bill', 'Produtos')], []).tipo).toBe('conflito')
  })

  it('acento e caixa não separam a mesma loja: "loja café" e "LOJA CAFE" com destinos diferentes no histórico = conflito, nenhuma escolhida sozinha', () => {
    const ativas = [ativa(1, 'lojaq café', 'Restaurante'), ativa(2, 'lojaq cafe', 'Outras')]
    expect(casar('LOJAQ CAFE', ativas, []).tipo).toBe('conflito')
    expect(casar('LOJAQ CAFÉ', ativas, []).tipo).toBe('conflito')
    // com o MESMO destino, a grafia diferente não cria conflito
    expect(casar('LOJAQ CAFE', [ativa(1, 'lojaq café', 'Outras'), ativa(2, 'lojaq cafe', 'Outras')], [])).toMatchObject({ tipo: 'correspondencia_unica', subcategoria: 'Outras' })
  })

  it('chave compacta curta (< 8) nunca entra: texto sem relação continua com a própria regra', () => {
    expect(casar('MERCADO SOL', [ativa(1, 'mercado sol', 'Feira'), ativa(2, 'm.s', 'Outras')], [])).toMatchObject({ tipo: 'correspondencia_unica', subcategoria: 'Feira' })
  })
})
