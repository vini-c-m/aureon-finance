import { describe, expect, it } from 'vitest'
import { determinarTipoEconomicoAutomatico, rotuloAlternativoPagamentoFaturaC6 } from '../../../app/domain/tipo-economico-automatico.js'

describe('tipo-economico-automatico — evidência estrutural forte, sem sinal/prefixo', () => {
  it('reconhece Estorno pelo texto, case-insensitive, SÓ nas origens C6 (extrato e fatura) — únicas com evidência real auditada', () => {
    expect(determinarTipoEconomicoAutomatico('ESTORNO TARIFA', 'lancamento-c6')).toEqual({ tipo: 'determinado', tipoEconomico: 'Estorno' })
    expect(determinarTipoEconomicoAutomatico('estorno de compra', 'lancamento-fatura-c6')).toEqual({ tipo: 'determinado', tipoEconomico: 'Estorno' })
  })

  it('Estorno NUNCA é inferido em origens sem evidência própria (Banco A, Santander, fatura Itaú) — mesmo texto idêntico', () => {
    expect(determinarTipoEconomicoAutomatico('ESTORNO TARIFA', 'lancamento-banco-a')).toEqual({ tipo: 'indeterminado' })
    expect(determinarTipoEconomicoAutomatico('ESTORNO TARIFA', 'lancamento-santander')).toEqual({ tipo: 'indeterminado' })
    expect(determinarTipoEconomicoAutomatico('ESTORNO TARIFA', 'lancamento-fatura-itau')).toEqual({ tipo: 'indeterminado' })
    expect(determinarTipoEconomicoAutomatico('ESTORNO TARIFA')).toEqual({ tipo: 'indeterminado' }) // sem origem informada: nenhum padrão de PagamentoFatura/Estorno
  })

  it('reconhece PagamentoFatura pelo rótulo institucional "PGTO FAT CARTAO" observado no C6 Extrato — só na origem C6', () => {
    expect(determinarTipoEconomicoAutomatico('PGTO FAT CARTAO C6', 'lancamento-c6')).toEqual({ tipo: 'determinado', tipoEconomico: 'PagamentoFatura' })
  })

  // F06 (auditoria forense Pacote 3): no extrato C6 real, "DEBITO DE CARTAO" acompanha a Descrição de um estabelecimento — é COMPRA no débito,
  // nunca pagamento de fatura. Antes era tipado como PagamentoFatura e a compra sumia das Saídas.
  it('"DEBITO DE CARTAO" (compra no débito) NÃO é PagamentoFatura no C6 — fica indeterminado, com ou sem estabelecimento no texto', () => {
    expect(determinarTipoEconomicoAutomatico('DEBITO DE CARTAO', 'lancamento-c6')).toEqual({ tipo: 'indeterminado' })
    expect(determinarTipoEconomicoAutomatico('DEBITO DE CARTAO Assinatura Streaming SP', 'lancamento-c6')).toEqual({ tipo: 'indeterminado' })
  })

  it('padrões do C6 Extrato NUNCA se aplicam a outra origem (Banco A, Santander, fatura C6) — mesmo texto idêntico', () => {
    expect(determinarTipoEconomicoAutomatico('PGTO FAT CARTAO C6', 'lancamento-banco-a')).toEqual({ tipo: 'indeterminado' })
    expect(determinarTipoEconomicoAutomatico('PGTO FAT CARTAO C6', 'lancamento-santander')).toEqual({ tipo: 'indeterminado' })
    expect(determinarTipoEconomicoAutomatico('PGTO FAT CARTAO C6', 'lancamento-fatura-c6')).toEqual({ tipo: 'indeterminado' })
  })

  it('reconhece PagamentoFatura pelo rótulo institucional "PAGAMENTO CARTAO CREDITO" observado no extrato Santander real — só natureza, nunca vínculo com uma fatura importada', () => {
    expect(determinarTipoEconomicoAutomatico('PAGAMENTO CARTAO CREDITO BCE', 'lancamento-santander')).toEqual({ tipo: 'determinado', tipoEconomico: 'PagamentoFatura' })
    expect(determinarTipoEconomicoAutomatico('pagamento cartao credito', 'lancamento-santander')).toEqual({ tipo: 'determinado', tipoEconomico: 'PagamentoFatura' })
  })

  it('o padrão Santander NUNCA se aplica a outra origem, mesmo texto idêntico', () => {
    expect(determinarTipoEconomicoAutomatico('PAGAMENTO CARTAO CREDITO BCE', 'lancamento-banco-a')).toEqual({ tipo: 'indeterminado' })
    expect(determinarTipoEconomicoAutomatico('PAGAMENTO CARTAO CREDITO BCE', 'lancamento-c6')).toEqual({ tipo: 'indeterminado' })
  })

  it('sem origem informada (chamador legado): nenhum padrão de PagamentoFatura/Estorno é aplicado — nunca um comportamento cross-origem por omissão', () => {
    expect(determinarTipoEconomicoAutomatico('PGTO FAT CARTAO C6')).toEqual({ tipo: 'indeterminado' })
    expect(determinarTipoEconomicoAutomatico('PAGAMENTO CARTAO CREDITO BCE')).toEqual({ tipo: 'indeterminado' })
  })

  // AUR-GEN-02: grafia alternativa do rótulo C6. O texto C6 chega como Título (+ Descrição quando o Título não nomeia o emissor — extrairTextoClassificacao).
  it('AUR-GEN-02: variações do rótulo de pagamento de fatura no extrato C6, com cartão/emissor nomeado, são PagamentoFatura (saída)', () => {
    const pagamento = { tipo: 'determinado', tipoEconomico: 'PagamentoFatura' }
    expect(determinarTipoEconomicoAutomatico('PAGAMENTO DE FATURA C6 BANK', 'lancamento-c6', 'saida')).toEqual(pagamento)
    expect(determinarTipoEconomicoAutomatico('Pagamento de Fatura Cartão C6', 'lancamento-c6', 'saida')).toEqual(pagamento)
    expect(determinarTipoEconomicoAutomatico('PAGTO FATURA CARTAO', 'lancamento-c6', 'saida')).toEqual(pagamento)
    expect(determinarTipoEconomicoAutomatico('PAG FAT BANCO C6 S.A.', 'lancamento-c6', 'saida')).toEqual(pagamento)
    expect(determinarTipoEconomicoAutomatico('PAGAMENTO FATURA C6', 'lancamento-c6')).toEqual(pagamento) // chamador sem sentido: igual ao rótulo histórico
    // o rótulo histórico continua igual
    expect(determinarTipoEconomicoAutomatico('PGTO FAT CARTAO C6', 'lancamento-c6', 'saida')).toEqual(pagamento)
  })

  it('AUR-GEN-02: "pagamento"/"fatura" sozinhos NÃO bastam — conta de consumo, DARF, boleto, crédito e outras origens continuam indeterminados', () => {
    const nada = { tipo: 'indeterminado' }
    expect(determinarTipoEconomicoAutomatico('PAGAMENTO DE FATURA', 'lancamento-c6', 'saida')).toEqual(nada) // sem emissor/cartão
    expect(determinarTipoEconomicoAutomatico('PAGAMENTO DE FATURA OPERADORA TELEFONIA', 'lancamento-c6', 'saida')).toEqual(nada)
    expect(determinarTipoEconomicoAutomatico('PAGAMENTO DE FATURA ENERGIA ELETRICA', 'lancamento-c6', 'saida')).toEqual(nada)
    expect(determinarTipoEconomicoAutomatico('PAGAMENTO DARF', 'lancamento-c6', 'saida')).toEqual(nada)
    expect(determinarTipoEconomicoAutomatico('PAGAMENTO DE BOLETO C6 BANK', 'lancamento-c6', 'saida')).toEqual(nada)
    expect(determinarTipoEconomicoAutomatico('LOJA FATURA C6 CENTRO', 'lancamento-c6', 'saida')).toEqual(nada) // palavra no meio do nome não é rótulo
    expect(determinarTipoEconomicoAutomatico('Pix enviado para PAGAMENTO DE FATURA C6', 'lancamento-c6', 'saida')).toEqual(nada)
    expect(determinarTipoEconomicoAutomatico('PAGAMENTO DE FATURA C6 BANK', 'lancamento-c6', 'entrada')).toEqual(nada) // crédito nunca
    expect(determinarTipoEconomicoAutomatico('PAGAMENTO DE FATURA C6 BANK', 'lancamento-banco-a', 'saida')).toEqual(nada)
    expect(determinarTipoEconomicoAutomatico('PAGAMENTO DE FATURA C6 BANK', 'lancamento-santander', 'saida')).toEqual(nada)
    expect(determinarTipoEconomicoAutomatico('PAGAMENTO DE FATURA C6 BANK', 'lancamento-fatura-c6', 'saida')).toEqual(nada)
  })

  // Complemento Santander (autorizado em 06/12/2026): texto do extrato = descrição + complemento.
  it('Santander: débito automático/pagamento de fatura que nomeia o cartão Santander é PagamentoFatura (saída); o rótulo histórico continua', () => {
    const pagamento = { tipo: 'determinado', tipoEconomico: 'PagamentoFatura' }
    expect(determinarTipoEconomicoAutomatico('DEBITO AUT. FATURA CARTAO SANTANDER', 'lancamento-santander', 'saida')).toEqual(pagamento)
    expect(determinarTipoEconomicoAutomatico('DÉBITO AUTOMÁTICO FATURA CARTÃO SANTANDER', 'lancamento-santander', 'saida')).toEqual(pagamento)
    expect(determinarTipoEconomicoAutomatico('DEB AUT FAT SANTANDER CARTAO', 'lancamento-santander', 'saida')).toEqual(pagamento)
    expect(determinarTipoEconomicoAutomatico('PAGAMENTO DE FATURA CARTAO SANTANDER', 'lancamento-santander', 'saida')).toEqual(pagamento)
    expect(determinarTipoEconomicoAutomatico('DEBITO AUT. FATURA CARTAO SANTANDER', 'lancamento-santander')).toEqual(pagamento) // sentido desconhecido
    expect(determinarTipoEconomicoAutomatico('PAGAMENTO CARTAO CREDITO BCE CARTAO FINAL', 'lancamento-santander', 'saida')).toEqual(pagamento) // histórico
  })

  it('Santander: débito automático de conta de consumo, "fatura" sem cartão/emissor, crédito e outras origens continuam indeterminados', () => {
    const nada = { tipo: 'indeterminado' }
    expect(determinarTipoEconomicoAutomatico('DEBITO AUT. FATURA', 'lancamento-santander', 'saida')).toEqual(nada)
    expect(determinarTipoEconomicoAutomatico('DEB AUT FAT CARTAO', 'lancamento-santander', 'saida')).toEqual(nada) // cartão sem emissor
    expect(determinarTipoEconomicoAutomatico('DEBITO AUT. FATURA SANTANDER SEGUROS', 'lancamento-santander', 'saida')).toEqual(nada) // emissor sem cartão
    expect(determinarTipoEconomicoAutomatico('PGTO FAT CARTAO C6', 'lancamento-santander', 'saida')).toEqual(nada) // outro emissor
    expect(determinarTipoEconomicoAutomatico('DEBITO AUT. FATURA OPERADORA TELEFONIA', 'lancamento-santander', 'saida')).toEqual(nada)
    expect(determinarTipoEconomicoAutomatico('DEBITO AUT. CONTA ENERGIA ELETRICA', 'lancamento-santander', 'saida')).toEqual(nada)
    expect(determinarTipoEconomicoAutomatico('DEBITO AUTOMATICO SEGURO CARTAO PROTEGIDO', 'lancamento-santander', 'saida')).toEqual(nada) // sem "fatura"
    expect(determinarTipoEconomicoAutomatico('COMPRA CARTAO DEBITO LOJA FATURA', 'lancamento-santander', 'saida')).toEqual(nada) // rótulo não é o início
    expect(determinarTipoEconomicoAutomatico('PIX ENVIADO DEBITO AUT FATURA CARTAO', 'lancamento-santander', 'saida')).toEqual(nada)
    expect(determinarTipoEconomicoAutomatico('DEBITO AUT. FATURA CARTAO SANTANDER', 'lancamento-santander', 'entrada')).toEqual(nada) // crédito nunca
    expect(determinarTipoEconomicoAutomatico('DEBITO AUT. FATURA CARTAO SANTANDER', 'lancamento-banco-a', 'saida')).toEqual(nada)
    expect(determinarTipoEconomicoAutomatico('DEBITO AUT. FATURA CARTAO SANTANDER', 'lancamento-c6', 'saida')).toEqual(nada) // C6 mantém só o rótulo dele
  })

  // Revalidação independente (06/12/2026): mencionar o cartão no favorecido não é pagar a fatura. Casos dos controles inéditos da auditoria independente (texto como chega ao motor).
  it('revalidação: o favorecido precisa SER o cartão/emissor — serviço, seguro ou compra que só mencionam o cartão continuam indeterminados', () => {
    const pagamento = { tipo: 'determinado', tipoEconomico: 'PagamentoFatura' }
    const nada = { tipo: 'indeterminado' }
    // C6: Título "PAGAMENTO DE FATURA"/"PAGTO DE FATURA" + Descrição
    expect(determinarTipoEconomicoAutomatico('PAGTO DE FATURA C6 BANK', 'lancamento-c6', 'saida')).toEqual(pagamento)
    expect(determinarTipoEconomicoAutomatico('PAGAMENTO DE FATURA TELEFONIA PAGA COM CARTAO DE DEBITO', 'lancamento-c6', 'saida')).toEqual(nada)
    expect(determinarTipoEconomicoAutomatico('PAGAMENTO DE FATURA SEGURO PROTECAO CARTAO C6', 'lancamento-c6', 'saida')).toEqual(nada)
    expect(determinarTipoEconomicoAutomatico('PAGAMENTO DE FATURA TELEFONIA VIA DEBITO EM CONTA', 'lancamento-c6', 'saida')).toEqual(nada)
    expect(determinarTipoEconomicoAutomatico('PAGAMENTO DE FATURA C6 BANK', 'lancamento-c6', 'entrada')).toEqual(nada)
    expect(determinarTipoEconomicoAutomatico('PAGTO FATURA CARTAO C6 LOJA CENTRO', 'lancamento-c6', 'saida')).toEqual(nada) // Título com cartão, favorecido é outro
    // Santander: descrição "DEBITO AUT. FATURA" + complemento
    expect(determinarTipoEconomicoAutomatico('DÉBITO AUTOMÁTICO FATURA CARTAO SANTANDER', 'lancamento-santander', 'saida')).toEqual(pagamento)
    expect(determinarTipoEconomicoAutomatico('DEBITO AUT. FATURA SEGURO DO CARTAO SANTANDER', 'lancamento-santander', 'saida')).toEqual(nada)
    expect(determinarTipoEconomicoAutomatico('DEBITO AUT. FATURA TELEFONIA PAGA COM CARTAO DE DEBITO SANTANDER', 'lancamento-santander', 'saida')).toEqual(nada)
    expect(determinarTipoEconomicoAutomatico('DEBITO AUT. FATURA SEGURO RESIDENCIAL SANTANDER', 'lancamento-santander', 'saida')).toEqual(nada)
    expect(determinarTipoEconomicoAutomatico('DEBITO AUT. FATURA CARTAO SANTANDER', 'lancamento-santander', 'entrada')).toEqual(nada)
    // identificação completa do emissor continua aceita
    expect(determinarTipoEconomicoAutomatico('DEBITO AUT. FATURA CARTAO DE CREDITO BANCO SANTANDER S.A.', 'lancamento-santander', 'saida')).toEqual(pagamento)
  })

  it('AUR-GEN-02: a Descrição entra no texto sempre que o Título é o rótulo alternativo (não o institucional)', () => {
    expect(rotuloAlternativoPagamentoFaturaC6('PAGAMENTO DE FATURA')).toBe(true)
    expect(rotuloAlternativoPagamentoFaturaC6('Pagto. Fatura')).toBe(true)
    expect(rotuloAlternativoPagamentoFaturaC6('PAGTO FATURA CARTAO C6')).toBe(true) // menciona o cartão, mas o favorecido está na Descrição
    expect(rotuloAlternativoPagamentoFaturaC6('PGTO FAT CARTAO C6')).toBe(false) // institucional: texto inalterado
    expect(rotuloAlternativoPagamentoFaturaC6('PAGAMENTO DARF')).toBe(false)
    expect(rotuloAlternativoPagamentoFaturaC6('DEBITO DE CARTAO')).toBe(false)
    expect(rotuloAlternativoPagamentoFaturaC6('Pix enviado para FULANO')).toBe(false)
  })

  it('nunca classifica PIX genericamente por sinal/prefixo', () => {
    expect(determinarTipoEconomicoAutomatico('PIX - RECEBIDO', 'lancamento-santander')).toEqual({ tipo: 'indeterminado' })
    expect(determinarTipoEconomicoAutomatico('PIX - ENVIADO', 'lancamento-santander')).toEqual({ tipo: 'indeterminado' })
  })

  it('texto sem evidência estrutural fica indeterminado', () => {
    expect(determinarTipoEconomicoAutomatico('COMPRA MERCADO XYZ', 'lancamento-c6')).toEqual({ tipo: 'indeterminado' })
  })

  it('Estorno tem prioridade quando o texto contém as duas evidências (mesma origem)', () => {
    expect(determinarTipoEconomicoAutomatico('ESTORNO DEBITO DE CARTAO', 'lancamento-c6')).toEqual({ tipo: 'determinado', tipoEconomico: 'Estorno' })
  })
})



describe('tipo-economico-automatico — Tesouro Direto no extrato Santander (F03: movimentação patrimonial, não receita)', () => {
  it('"CREDITO TESOURO DIRETO" vira ResgateInvestimento no extrato Santander', () => {
    expect(determinarTipoEconomicoAutomatico('CREDITO TESOURO DIRETO', 'lancamento-santander')).toEqual({ tipo: 'determinado', tipoEconomico: 'ResgateInvestimento' })
    expect(determinarTipoEconomicoAutomatico('credito tesouro direto', 'lancamento-santander')).toEqual({ tipo: 'determinado', tipoEconomico: 'ResgateInvestimento' })
  })

  it('"DEBITO IR TESOURO DIRETO" NÃO é resgate — é o imposto retido, uma saída (a categoria vem da regra do usuário)', () => {
    expect(determinarTipoEconomicoAutomatico('DEBITO IR TESOURO DIRETO', 'lancamento-santander')).toEqual({ tipo: 'indeterminado' })
    expect(determinarTipoEconomicoAutomatico('debito ir tesouro direto', 'lancamento-santander')).toEqual({ tipo: 'indeterminado' })
  })

  it('NUNCA em outra origem (mesmo texto idêntico) nem sem origem — sem evidência própria não há inferência', () => {
    for (const origem of ['lancamento-banco-a', 'lancamento-c6', 'lancamento-fatura-c6', 'lancamento-fatura-itau']) {
      expect(determinarTipoEconomicoAutomatico('CREDITO TESOURO DIRETO', origem)).toEqual({ tipo: 'indeterminado' })
    }
    expect(determinarTipoEconomicoAutomatico('CREDITO TESOURO DIRETO')).toEqual({ tipo: 'indeterminado' })
  })

  it('só o rótulo institucional no INÍCIO do texto: menção em meio a outro texto (ex.: nome de pessoa/comerciante) não tipa', () => {
    expect(determinarTipoEconomicoAutomatico('PIX ENVIADO Fulano Credito Tesouro Direto Ltda', 'lancamento-santander')).toEqual({ tipo: 'indeterminado' })
  })
})


describe('tipo-economico-automatico — transferência entre contas próprias NÃO nasce do texto (E5: sem cadastro de identidade)', () => {
  it('PIX/TED nominal, em qualquer origem, é indeterminado: só a prova documental (prova-transferencia-propria) tipa como TransferenciaInterna', () => {
    expect(determinarTipoEconomicoAutomatico('PIX enviado para FULANO DE TAL TESTE', 'lancamento-santander')).toEqual({ tipo: 'indeterminado' })
    expect(determinarTipoEconomicoAutomatico('TED RECEBIDA FULANO DE TAL TESTE', 'lancamento-santander')).toEqual({ tipo: 'indeterminado' })
    expect(determinarTipoEconomicoAutomatico('PIX AGENDADO Fulano de Tal Teste Silva', 'lancamento-santander')).toEqual({ tipo: 'indeterminado' })
    expect(determinarTipoEconomicoAutomatico('Pix - Recebido 10/02 07:25 11111111111 FULANO DE TAL', 'lancamento-banco-a')).toEqual({ tipo: 'indeterminado' })
  })
})

describe('Aplicação automática "BB Rende Fácil" (só Banco A, sentido do contrato canônico)', () => {
  it('saída = AporteInvestimento; entrada = ResgateInvestimento', () => {
    expect(determinarTipoEconomicoAutomatico('BB Rende Fácil Rende Facil', 'lancamento-banco-a', 'saida')).toEqual({ tipo: 'determinado', tipoEconomico: 'AporteInvestimento' })
    expect(determinarTipoEconomicoAutomatico('BB Rende Fácil Rende Facil', 'lancamento-banco-a', 'entrada')).toEqual({ tipo: 'determinado', tipoEconomico: 'ResgateInvestimento' })
  })
  it('sem sentido canônico, em outra origem ou com o rótulo no meio do texto: indeterminado (nunca por semelhança)', () => {
    expect(determinarTipoEconomicoAutomatico('BB Rende Fácil Rende Facil', 'lancamento-banco-a')).toEqual({ tipo: 'indeterminado' })
    expect(determinarTipoEconomicoAutomatico('BB Rende Fácil Rende Facil', 'lancamento-santander', 'saida')).toEqual({ tipo: 'indeterminado' })
    expect(determinarTipoEconomicoAutomatico('PIX PARA BB RENDE FACIL LTDA', 'lancamento-banco-a', 'saida')).toEqual({ tipo: 'indeterminado' })
  })
})
