import { describe, expect, it } from 'vitest'
import { alertaNatureza, alertaValor, ehTextoBoleto, ehTextoPixTed, lerPropriedadesDeAlertas } from '../../../app/domain/decisoes-aprovadas.js'
import { montarBaseConhecimento, type FontesBaseConhecimento } from '../../../app/domain/base-conhecimento.js'
import { encontrarCorrespondenciaSeletiva, type RegraCandidata, type RegraEmRevisaoCandidata } from '../../../app/domain/correspondencia-seletiva.js'

/** Decisões aprovadas de comerciante/texto, natureza (fatura de cartão), valor exato e apresentação de PIX/TED e boletos (último recurso). Dados 100% sintéticos. */

describe('Alertas e rótulos', () => {
  it('lê natureza e valor exato dos alertas; desconhecido ou malformado é ignorado', () => {
    expect(lerPropriedadesDeAlertas(['decisao_aprovada', alertaNatureza('PagamentoFatura'), alertaValor(34500)])).toEqual({ natureza: 'PagamentoFatura', valorExatoCentavos: 34500, origens: null })
    expect(lerPropriedadesDeAlertas(['decisao_aprovada', alertaNatureza('AporteInvestimento')])).toEqual({ natureza: 'AporteInvestimento', valorExatoCentavos: null, origens: null })
    expect(lerPropriedadesDeAlertas(['natureza:ResgateInvestimento'])).toEqual({ natureza: null, valorExatoCentavos: null, origens: null }) // só as naturezas aprovadas
    expect(lerPropriedadesDeAlertas(['natureza:Despesa', 'valor:abc', 'valor:-3', 'classe_comerciante'])).toEqual({ natureza: null, valorExatoCentavos: null, origens: null })
  })
  it('reconhece PIX/TED e boleto pelo rótulo no INÍCIO; crédito de conta-salário e texto que só contém a palavra não contam', () => {
    for (const t of ['pix enviado fulano', 'pix recebido x', 'ted recebida y', 'pix - enviado 10/03', 'pix agendado z']) expect(ehTextoPixTed(t)).toBe(true)
    for (const t of ['ted conta salario fulano', 'compra pix store', 'pixel loja', 'pagamento cartao credito']) expect(ehTextoPixTed(t)).toBe(false)
    expect(ehTextoBoleto('pagamento de boleto outros bancos x')).toBe(true)
    expect(ehTextoBoleto('pagamento de boleto')).toBe(true)
    expect(ehTextoBoleto('compra pagamento de boleto')).toBe(false)
  })
})

const regra = (id: number, chave: string, sub: string, o: Partial<RegraCandidata> = {}): RegraCandidata => ({ id, chaveNormalizada: chave, categoria: 'C', subcategoria: sub, versao: 1, sentido: 'saida', ...o })
const aprovada = (id: number, chave: string, sub: string, o: Partial<RegraCandidata> = {}) => regra(id, chave, sub, { decisaoAprovada: true, ...o })
const apres = (id: number, sub: string, sentido: 'entrada' | 'saida', tipo: 'pix' | 'boleto' = 'pix'): RegraCandidata =>
  regra(id, `apresentacao ${sub}`, sub, { sentido, ...(tipo === 'pix' ? { apresentacaoPixTed: true } : { apresentacaoBoleto: true }) })
const opc = { especificaPrevalece: true }

describe('Casador: decisão aprovada de comerciante', () => {
  it('prevalece sobre o histórico do usuário, inclusive quando ele está em conflito ou em revisão com outro destino', () => {
    const historicoA = regra(1, 'loja exemplo', 'Hist A')
    const historicoB = regra(2, 'loja exemplo', 'Hist B')
    const emRevisao: RegraEmRevisaoCandidata = { id: 3, chaveNormalizada: 'loja exemplo', categoria: 'C', subcategoria: 'Rev', sentido: 'saida', motivos: ['alvos_divergentes'] }
    expect(encontrarCorrespondenciaSeletiva('LOJA EXEMPLO CENTRO', 'saida', [historicoA, historicoB], [], opc)).toMatchObject({ tipo: 'conflito' }) // sem a aprovação, nada decide
    const r = encontrarCorrespondenciaSeletiva('LOJA EXEMPLO CENTRO', 'saida', [historicoA, historicoB, aprovada(9, 'loja exemplo', 'Aprovada')], [emRevisao], opc)
    expect(r).toMatchObject({ tipo: 'correspondencia_unica', subcategoria: 'Aprovada', regraId: 9 })
  })
  it('vence a chave mais longa que contém as outras (genérica + específica), e a natureza vem da mais específica', () => {
    const regras = [aprovada(1, 'pagamento de boleto', 'Boletos'), aprovada(2, 'pagamento de boleto outros bancos banco emissor', 'Boletos', { natureza: 'PagamentoFatura' })]
    expect(encontrarCorrespondenciaSeletiva('PAGAMENTO DE BOLETO OUTROS BANCOS BANCO EMISSOR SA', 'saida', regras, [], opc)).toMatchObject({ tipo: 'correspondencia_unica', natureza: 'PagamentoFatura', regraId: 2 })
    const outro = encontrarCorrespondenciaSeletiva('PAGAMENTO DE BOLETO OUTROS BANCOS OUTRO BENEFICIARIO', 'saida', regras, [], opc)
    expect(outro).toMatchObject({ tipo: 'correspondencia_unica', regraId: 1 })
    expect((outro as { natureza?: unknown }).natureza).toBeUndefined() // boleto comum não ganha natureza
  })
  it('duas aprovações com destinos diferentes e sem relação de especificidade: conflito (nunca escolhe)', () => {
    expect(encontrarCorrespondenciaSeletiva('ALFA BETA', 'saida', [aprovada(1, 'alfa', 'A'), aprovada(2, 'beta', 'B')], [], opc)).toMatchObject({ tipo: 'conflito', motivo: 'ativas_divergentes' })
  })
  it('respeita o sentido e o valor exato (recebimento recorrente de valor fixo)', () => {
    const r = aprovada(1, 'pessoa recorrente', 'Fixo', { sentido: 'entrada', valorExatoCentavos: 34_500 })
    expect(encontrarCorrespondenciaSeletiva('PIX RECEBIDO PESSOA RECORRENTE', 'entrada', [r], [], { ...opc, valorCentavosAbs: 34_500 })).toMatchObject({ tipo: 'correspondencia_unica', subcategoria: 'Fixo' })
    expect(encontrarCorrespondenciaSeletiva('PIX RECEBIDO PESSOA RECORRENTE', 'entrada', [r], [], { ...opc, valorCentavosAbs: 11_191_152 })).toEqual({ tipo: 'sem_correspondencia' })
    expect(encontrarCorrespondenciaSeletiva('PIX RECEBIDO PESSOA RECORRENTE', 'saida', [r], [], { ...opc, valorCentavosAbs: 34_500 })).toEqual({ tipo: 'sem_correspondencia' })
  })
})

describe('Casador: apresentação de PIX/TED e boletos (último recurso)', () => {
  const enviados = apres(10, 'PIX e TED Enviados', 'saida')
  const recebidos = apres(11, 'PIX e TED Recebidos', 'entrada')
  const boletos = apres(12, 'Boletos', 'saida', 'boleto')
  const todas = [enviados, recebidos, boletos]

  it('aplica por sentido bancário quando nada mais casa; enviado = saída, recebido = entrada', () => {
    expect(encontrarCorrespondenciaSeletiva('PIX ENVIADO FULANO', 'saida', todas, [], opc)).toMatchObject({ tipo: 'correspondencia_unica', subcategoria: 'PIX e TED Enviados' })
    expect(encontrarCorrespondenciaSeletiva('PIX RECEBIDO FULANO', 'entrada', todas, [], opc)).toMatchObject({ tipo: 'correspondencia_unica', subcategoria: 'PIX e TED Recebidos' })
    expect(encontrarCorrespondenciaSeletiva('PAGAMENTO DE BOLETO OUTROS BANCOS X', 'saida', todas, [], opc)).toMatchObject({ tipo: 'correspondencia_unica', subcategoria: 'Boletos' })
  })
  it('nunca vence uma regra: histórico, aprovada e aprendida do usuário têm precedência', () => {
    expect(encontrarCorrespondenciaSeletiva('PIX ENVIADO FULANO', 'saida', [...todas, regra(1, 'fulano', 'Do cliente')], [], opc)).toMatchObject({ subcategoria: 'Do cliente' })
    expect(encontrarCorrespondenciaSeletiva('PIX ENVIADO FULANO', 'saida', [...todas, aprovada(2, 'fulano', 'Aprovada')], [], opc)).toMatchObject({ subcategoria: 'Aprovada' })
  })
  it('só atua em PIX/TED e boleto: compra comum, crédito de conta-salário e sentido indefinido ficam sem apresentação', () => {
    expect(encontrarCorrespondenciaSeletiva('COMPRA LOJA QUALQUER', 'saida', todas, [], opc)).toEqual({ tipo: 'sem_correspondencia' })
    expect(encontrarCorrespondenciaSeletiva('TED CONTA SALARIO EMPRESA', 'entrada', todas, [], opc)).toEqual({ tipo: 'sem_correspondencia' })
    expect(encontrarCorrespondenciaSeletiva('PIX ENVIADO FULANO', null, todas, [], opc)).toEqual({ tipo: 'sem_correspondencia' })
  })
  it('regra do usuário que não pode ser automática neste sentido cede à apresentação; permitida, não', () => {
    const doCliente = regra(1, 'pessoa x', 'Pagamento de Cartões', { sentido: null })
    const naoEmEntrada = (c: string) => c !== 'C' // simula a categoria bloqueada no crédito
    expect(encontrarCorrespondenciaSeletiva('PIX RECEBIDO PESSOA X', 'entrada', [...todas, doCliente], [], { ...opc, categoriaPermitida: naoEmEntrada })).toMatchObject({ subcategoria: 'PIX e TED Recebidos' })
    expect(encontrarCorrespondenciaSeletiva('PIX RECEBIDO PESSOA X', 'entrada', [...todas, doCliente], [], { ...opc, categoriaPermitida: () => true })).toMatchObject({ subcategoria: 'Pagamento de Cartões' })
    // sem apresentação configurada, o comportamento anterior é mantido (a regra segue e o motor a bloqueia depois)
    expect(encontrarCorrespondenciaSeletiva('PIX RECEBIDO PESSOA X', 'entrada', [doCliente], [], { ...opc, categoriaPermitida: naoEmEntrada })).toMatchObject({ tipo: 'correspondencia_unica', subcategoria: 'Pagamento de Cartões' })
  })
})

const fontes = (extra: Partial<FontesBaseConhecimento['despesas']> = {}): FontesBaseConhecimento => ({
  despesas: {
    planoDeContas: [{ categoria: 'Compras', subcategoria: 'Geral' }, { categoria: 'Movimentos', subcategoria: 'Enviados' }, { categoria: 'Movimentos', subcategoria: 'Recebidos' }, { categoria: 'Movimentos', subcategoria: 'Boletos' }],
    tabRegras: [], historico: [], regrasComplementares: [], extensoesTaxonomia: [], mapeamentoCategoriaEmissor: [], ...extra
  },
  patrimonio: { taxonomia: [], mapeamentoAtivos: [] }
})
const regras = (f: FontesBaseConhecimento) => montarBaseConhecimento(f).conteudo.despesas.regras.filter((r) => r.origens.includes('aprovada'))

describe('Pacote: decisões aprovadas e apresentação', () => {
  it('decisão aprovada vira regra ativa com alertas de natureza e valor; chave com data é descartada; chave curta é marcada', () => {
    const r = regras(fontes({ decisoesAprovadas: [{ chaves: ['Loja Exemplo', 'sufixo 10/03', 'abc'], sentido: 'saida', categoria: 'Compras', subcategoria: 'Geral', natureza: 'PagamentoFatura', valorCentavos: 12345 }] }))
    expect(r.map((x) => x.chave).sort()).toEqual(['abc', 'loja exemplo'])
    const loja = r.find((x) => x.chave === 'loja exemplo')!
    expect(loja).toMatchObject({ estado: 'ativa', sentido: 'saida', motivos: [] })
    expect(loja.alertas).toEqual(expect.arrayContaining(['decisao_aprovada', 'natureza:PagamentoFatura', 'valor:12345']))
    expect(r.find((x) => x.chave === 'abc')!.alertas).toContain('chave_curta')
  })
  it('destino fora da taxonomia ou duas aprovações divergentes para a mesma chave: em revisão (nada decide em silêncio)', () => {
    expect(regras(fontes({ decisoesAprovadas: [{ chaves: ['loja x'], categoria: 'Inexistente', subcategoria: 'Nada' }] }))[0]).toMatchObject({ estado: 'necessita_revisao', motivos: ['alvo_fora_da_taxonomia'] })
    const duas = regras(fontes({ decisoesAprovadas: [{ chaves: ['loja x'], categoria: 'Compras', subcategoria: 'Geral' }, { chaves: ['loja x'], categoria: 'Movimentos', subcategoria: 'Boletos' }] }))
    expect(duas).toHaveLength(2)
    expect(duas.every((x) => x.estado === 'necessita_revisao' && x.motivos.includes('alvos_divergentes'))).toBe(true)
  })
  it('apresentação gera uma regra por sentido (saída/entrada) e uma para boletos, marcadas como último recurso; ausente = nenhuma', () => {
    const r = regras(fontes({ apresentacaoPixTed: { enviados: { categoria: 'Movimentos', subcategoria: 'Enviados' }, recebidos: { categoria: 'Movimentos', subcategoria: 'Recebidos' }, boletos: { categoria: 'Movimentos', subcategoria: 'Boletos' } } }))
    expect(r.map((x) => [x.sentido, x.alertas[0]])).toEqual(
      expect.arrayContaining([['saida', 'apresentacao_pix_ted'], ['entrada', 'apresentacao_pix_ted'], ['saida', 'apresentacao_boleto']])
    )
    expect(r).toHaveLength(3)
    expect(regras(fontes())).toHaveLength(0)
  })
})
