import { describe, expect, it } from 'vitest'
import { montarBaseConhecimento, type FontesBaseConhecimento } from '../../../app/domain/base-conhecimento.js'
import { encontrarCorrespondenciaSeletiva, nomeCasaContraparteAprovada, type RegraCandidata, type RegraEmRevisaoCandidata } from '../../../app/domain/correspondencia-seletiva.js'
import { categoriaPodeSerAutomaticaEmEntrada, categoriaPodeSerAutomaticaEmSaida } from '../../../app/domain/categoria-entrada.js'

/** Contrapartes de PIX/TED aprovadas por uma pessoa: casam por NOME EXATO (nunca por trecho), prevalecem sobre histórico/classe e respeitam o sentido. Nomes 100% sintéticos. */
const ENVIADO = { direcao: 'enviado' as const, nome: 'fulano exemplo da silva' }
const RECEBIDO = { direcao: 'recebido' as const, nome: 'fulano exemplo da silva' }

const aprovada = (id: number, nome: string, sub: string, sentido: 'entrada' | 'saida' | null = null): RegraCandidata => ({ id, chaveNormalizada: nome, categoria: 'Grupo', subcategoria: sub, versao: 1, sentido, contraparteAprovada: true })
const texto = (nome: string, op = 'PIX ENVIADO') => `${op} ${nome}`

describe('Nome da contraparte aprovada: igualdade, nunca trecho', () => {
  it('igual (sem acento/caixa/espaços) casa; nome maior ou menor com o mesmo começo NÃO casa', () => {
    expect(nomeCasaContraparteAprovada('Fulano  Exemplo da SILVA', 'fulano exemplo da silva')).toBe(true)
    expect(nomeCasaContraparteAprovada('Beltrano Álvaro Souza', 'beltrano alvaro souza')).toBe(true)
    expect(nomeCasaContraparteAprovada('fulano exemplo da silva neto', 'fulano exemplo da silva')).toBe(false) // outro nome que começa igual
    expect(nomeCasaContraparteAprovada('fulano exemplo da', 'fulano exemplo da silva')).toBe(false)
    expect(nomeCasaContraparteAprovada('', 'fulano')).toBe(false)
  })
  // O prefixo vale só quando o DOCUMENTO observado cortou o nome. Antes, um aprovado cortado (25) casava com qualquer nome inteiro mais longo — homônimo.
  it('Nome observado INTEIRO mais longo que um aprovado cortado (25) NÃO casa — pode ser outra pessoa', () => {
    const cortado = 'beltrana exemplar de sant' // 25 caracteres
    expect(cortado).toHaveLength(25)
    expect(nomeCasaContraparteAprovada('beltrana exemplar de santos', cortado)).toBe(false)
    expect(nomeCasaContraparteAprovada('beltrana exemplar de santos', cortado, false)).toBe(false)
    expect(nomeCasaContraparteAprovada('beltrana exemplar de sa', cortado)).toBe(false)
    expect(nomeCasaContraparteAprovada('fulano exemplo da silva neto', 'fulano exemplo da silva')).toBe(false)
  })
  it('Documento que CORTOU o nome (Santander 25, detalhe do BB) — o observado casa com o aprovado igual ou com o nome inteiro que começa por ele', () => {
    const cortado = 'beltrana exemplar de sant'
    expect(nomeCasaContraparteAprovada(cortado, cortado, true)).toBe(true)
    expect(nomeCasaContraparteAprovada(cortado, 'beltrana exemplar de santos', true)).toBe(true)
    expect(nomeCasaContraparteAprovada(cortado, 'beltrana exemplar de santos', false)).toBe(false) // documento que não corta: só igualdade
    expect(nomeCasaContraparteAprovada('beltrana', 'beltrana exemplar de santos', true)).toBe(false) // prefixo curto demais para identificar alguém
  })
})

describe('Casador: contraparte aprovada', () => {
  it('decide por nome exato e sentido; a categoria vem da aprovação', () => {
    const r = encontrarCorrespondenciaSeletiva(texto('Fulano Exemplo da Silva'), 'saida', [aprovada(1, 'fulano exemplo da silva', 'Estacionamento e Lavagem', 'saida')], [], { especificaPrevalece: false, contraparte: ENVIADO })
    expect(r).toMatchObject({ tipo: 'correspondencia_unica', subcategoria: 'Estacionamento e Lavagem', regraId: 1 })
  })
  it('regra de um sentido NÃO vale no outro (entrada/saída é o sentido bancário)', () => {
    const regras = [aprovada(1, 'fulano exemplo da silva', 'X', 'saida')]
    expect(encontrarCorrespondenciaSeletiva(texto('Fulano Exemplo da Silva', 'PIX RECEBIDO'), 'entrada', regras, [], { especificaPrevalece: false, contraparte: RECEBIDO })).toEqual({ tipo: 'sem_correspondencia' })
  })
  it('sem sentido declarado vale nos dois; direção do texto precisa concordar com o sentido da transação', () => {
    const regras = [aprovada(1, 'fulano exemplo da silva', 'Familia')]
    expect(encontrarCorrespondenciaSeletiva(texto('x'), 'saida', regras, [], { especificaPrevalece: false, contraparte: ENVIADO })).toMatchObject({ tipo: 'correspondencia_unica' })
    expect(encontrarCorrespondenciaSeletiva(texto('x'), 'entrada', regras, [], { especificaPrevalece: false, contraparte: RECEBIDO })).toMatchObject({ tipo: 'correspondencia_unica' })
    expect(encontrarCorrespondenciaSeletiva(texto('x'), 'entrada', regras, [], { especificaPrevalece: false, contraparte: ENVIADO })).toEqual({ tipo: 'sem_correspondencia' })
  })
  it('sem contraparte nomeada (ou outro nome) não casa; a regra aprovada nunca casa por trecho de texto', () => {
    const regras = [aprovada(1, 'fulano exemplo da silva', 'X')]
    expect(encontrarCorrespondenciaSeletiva('COMPRA fulano exemplo da silva LTDA', 'saida', regras, [], { especificaPrevalece: false, contraparte: null })).toEqual({ tipo: 'sem_correspondencia' })
    expect(encontrarCorrespondenciaSeletiva(texto('fulano exemplo da silva neto'), 'saida', regras, [], { especificaPrevalece: false, contraparte: { direcao: 'enviado', nome: 'fulano exemplo da silva neto' } })).toEqual({ tipo: 'sem_correspondencia' })
  })
  it('prevalece sobre regra de histórico/classe e sobre conflito de revisão do mesmo texto', () => {
    const historico: RegraCandidata = { id: 2, chaveNormalizada: 'pix enviado fulano exemplo da silva', categoria: 'Outro', subcategoria: 'Historico', versao: 1, sentido: 'saida' }
    const emRevisao: RegraEmRevisaoCandidata = { id: 3, chaveNormalizada: 'pix enviado fulano exemplo da silva', categoria: 'Outro', subcategoria: 'Divergente', sentido: 'saida', motivos: ['alvos_divergentes'] }
    const r = encontrarCorrespondenciaSeletiva(texto('Fulano Exemplo da Silva'), 'saida', [historico, aprovada(1, 'fulano exemplo da silva', 'Aprovada', 'saida')], [emRevisao], { especificaPrevalece: false, contraparte: ENVIADO })
    expect(r).toMatchObject({ tipo: 'correspondencia_unica', subcategoria: 'Aprovada' })
  })
  it('duas aprovações com destinos diferentes para o mesmo nome: conflito, nunca escolhe', () => {
    const r = encontrarCorrespondenciaSeletiva(texto('x'), 'saida', [aprovada(1, 'fulano exemplo da silva', 'A'), aprovada(2, 'fulano exemplo da silva', 'B')], [], { especificaPrevalece: false, contraparte: ENVIADO })
    expect(r).toMatchObject({ tipo: 'conflito', motivo: 'ativas_divergentes' })
  })
  it('contraparte aprovada em revisão (destino fora da taxonomia) não participa do casamento por trecho nem bloqueia', () => {
    const emRevisao: RegraEmRevisaoCandidata = { id: 9, chaveNormalizada: 'fulano exemplo da silva', categoria: 'Fora', subcategoria: 'Fora', motivos: ['alvo_fora_da_taxonomia'], contraparteAprovada: true }
    const historico: RegraCandidata = { id: 2, chaveNormalizada: 'pix enviado fulano', categoria: 'Outro', subcategoria: 'Historico', versao: 1, sentido: 'saida' }
    expect(encontrarCorrespondenciaSeletiva(texto('Fulano Exemplo da Silva'), 'saida', [historico], [emRevisao], { especificaPrevalece: false, contraparte: ENVIADO })).toMatchObject({ tipo: 'correspondencia_unica', subcategoria: 'Historico' })
  })
})

const fontes = (aprovadas: NonNullable<FontesBaseConhecimento['despesas']['contrapartesAprovadas']>, extensoes: Array<{ categoria: string; subcategoria: string }> = []): FontesBaseConhecimento => ({
  despesas: { planoDeContas: [{ categoria: 'Transporte', subcategoria: 'Manutenção' }], tabRegras: [], historico: [], regrasComplementares: [], extensoesTaxonomia: extensoes, mapeamentoCategoriaEmissor: [], contrapartesAprovadas: aprovadas },
  patrimonio: { taxonomia: [], mapeamentoAtivos: [] }
})
const regrasAprovadas = (f: FontesBaseConhecimento) => montarBaseConhecimento(f).conteudo.despesas.regras.filter((r) => r.origens.includes('aprovada'))

describe('Pacote: contrapartes aprovadas', () => {
  it('destino na taxonomia (plano ou extensão aprovada) → regras ativas, uma por forma do nome, marcadas como contraparte aprovada e sem acento', () => {
    const f = fontes([{ nomes: ['Beltrano Álvaro Souza', 'beltrano alvaro souza gouv'], sentido: 'saida', categoria: 'Transporte', subcategoria: 'Estacionamento e Lavagem' }], [{ categoria: 'Transporte', subcategoria: 'Estacionamento e Lavagem' }])
    const r = regrasAprovadas(f)
    expect(r.map((x) => x.chave)).toEqual(['beltrano alvaro souza', 'beltrano alvaro souza gouv'])
    expect(r.every((x) => x.estado === 'ativa' && x.sentido === 'saida' && x.alertas.includes('contraparte_aprovada') && x.motivos.length === 0)).toBe(true)
  })
  it('destino fora da taxonomia → em revisão (não decide); duas aprovações divergentes para o mesmo nome → ambas em revisão', () => {
    expect(regrasAprovadas(fontes([{ nomes: ['fulano exemplo'], categoria: 'Inexistente', subcategoria: 'Nada' }]))[0]).toMatchObject({ estado: 'necessita_revisao', motivos: ['alvo_fora_da_taxonomia'] })
    const duas = regrasAprovadas(fontes([{ nomes: ['fulano exemplo'], categoria: 'Transporte', subcategoria: 'Manutenção' }, { nomes: ['fulano exemplo'], categoria: 'Transporte', subcategoria: 'Estacionamento' }], [{ categoria: 'Transporte', subcategoria: 'Estacionamento' }]))
    expect(duas).toHaveLength(2)
    expect(duas.every((x) => x.estado === 'necessita_revisao' && x.motivos.includes('alvos_divergentes'))).toBe(true)
  })
  it('sem contrapartes aprovadas o pacote é idêntico ao anterior (nenhuma regra nova)', () => {
    expect(regrasAprovadas(fontes([]))).toHaveLength(0)
  })
})

describe('Família "Transferências Familiares": sentido bancário, sem presumir receita/despesa', () => {
  it('pode ser automática tanto em entrada quanto em saída; despesa comum continua bloqueada em entrada e Receitas em saída', () => {
    expect(categoriaPodeSerAutomaticaEmEntrada('Transferências Familiares')).toBe(true)
    expect(categoriaPodeSerAutomaticaEmSaida('Transferências Familiares')).toBe(true)
    expect(categoriaPodeSerAutomaticaEmEntrada('Transporte')).toBe(false)
    expect(categoriaPodeSerAutomaticaEmSaida('Receitas')).toBe(false)
  })
})
