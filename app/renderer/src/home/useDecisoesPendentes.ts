import { useEffect, useState } from 'react'
import type { DocumentosRecusadosIpc, ExtratosSobrepostosIpc, AtivosDivergentesIpc, NaturezasPagamentoIpc, CreditosFaturaAmbiguosIpc, AtivosSemTitularIpc, VersoesDocumentoIpc, DocumentoSemCompetenciaIpc, PendenciasFaturaC6Ipc, PendenciasFaturasItauIpc, OcrInterrompidosIpc, PendenciasOcrIpc, PendenciasQualificacaoRendaIpc, PendenciasRevisaoSantanderIpc, PendenciasVigenciaBtgIpc, PendenciasVigenciaSantanderIpc, ResumoPendencias, AtivosSemClassificacaoIpc, RevisaoFluxosContaIpc } from '../../../application/ipc-contract'
import { descricaoTipo } from '../pendencias/descricao-tipo'

/**
 * Decisões que dependem do usuário, compostas SÓ dos quatro contratos que a tela de Pendências já usa
 * (`pendencias.resumo`, `vigenciaSantander.pendencias`, `faturasItau.pendencias`, `faturaC6.pendencias`) — nenhum
 * IPC novo e nenhuma regra nova: cada contagem repete a do cabeçalho da própria seção em Pendências. Home e
 * sidebar compartilham esta semântica.
 *
 * Disciplina: se QUALQUER fonte não puder ser lida, `incompleto` fica `true` e a aplicação nunca declara "Tudo certo"
 * (ausência de informação ≠ nenhuma decisão). "A classificar" NÃO é decisão e nunca entra aqui.
 */
export type FonteDecisao = 'itens' | 'santander' | 'btg' | 'itau' | 'c6' | 'ocr' | 'ocrConferir' | 'ocrInterrompido' | 'revisaoSantander' | 'competencia' | 'rendaPendenteQualificacao' | 'ativosSemClassificacao' | 'fluxosContaBtg' | 'pixTedMaterial' | 'documentosRecusados' | 'extratosSobrepostos' | 'ativosDivergentes' | 'naturezasPagamento' | 'creditosFaturaAmbiguos' | 'ativosSemTitular' | 'versoesDocumento'

/**
 * A QUAL domínio cada fonte de decisão pertence. `Record` exaustivo: uma fonte nova não compila sem dono, então nenhuma pendência pode
 * ficar fora de Despesas e de Patrimônio (ambos mostram as suas; a visão transversal em Pendências mostra todas).
 */
export type DominioDecisao = 'despesas' | 'patrimonio'
export const DOMINIO_DA_FONTE: Record<FonteDecisao, DominioDecisao> = {
  itens: 'patrimonio', // data de liquidação de receita BTG
  btg: 'patrimonio', // vigência dos extratos BTG
  rendaPendenteQualificacao: 'patrimonio', // JCP à vista/aluguel
  competencia: 'patrimonio', // mês de documentos patrimoniais
  ativosSemClassificacao: 'patrimonio', // ativos que o Aureon não conseguiu classificar sozinho
  fluxosContaBtg: 'patrimonio', // movimentos da Conta BTG sem prova documental nem decisão
  santander: 'despesas', // vigência dos extratos Santander
  itau: 'despesas',
  c6: 'despesas',
  ocr: 'despesas',
  ocrConferir: 'despesas',
  ocrInterrompido: 'despesas',
  revisaoSantander: 'despesas',
  pixTedMaterial: 'despesas', // PIX/TED sem finalidade de valor material
  // O documento recusado não foi lido, então o domínio dele é desconhecido. Fica em Despesas, onde está o caso típico (extratos e faturas
  // protegidos por senha); a Home e a visão transversal de Pendências mostram sempre.
  documentosRecusados: 'despesas',
  extratosSobrepostos: 'despesas',
  ativosDivergentes: 'patrimonio',
  naturezasPagamento: 'despesas',
  creditosFaturaAmbiguos: 'despesas',
  ativosSemTitular: 'patrimonio',
  versoesDocumento: 'patrimonio'
}

/**
 * F8 (D2/U1) — dois níveis. "Precisa de você" bloqueia o uso real (conflito de versão, arquivo ou leitura que parou, mês ou data que o documento
 * não prova). "Para conferir quando quiser" nunca bloqueia: o que já é seguro entrou sozinho e o resto espera sem atrapalhar. `Record` exaustivo: fonte nova sem nível não compila.
 * Selo da sidebar e Home contam SÓ o primeiro nível.
 */
export type NivelDecisao = 'precisa-de-voce' | 'para-conferir'
export const NIVEL_DA_FONTE: Record<FonteDecisao, NivelDecisao> = {
  itens: 'precisa-de-voce', // data de liquidação ausente
  btg: 'precisa-de-voce', // conflito real de versão
  santander: 'precisa-de-voce', // conflito real de versão
  itau: 'precisa-de-voce', // conteúdo distinto no mesmo vencimento
  c6: 'precisa-de-voce', // equivalência/reemissão: risco de duplicar
  ocr: 'precisa-de-voce', // fatura com linha que o OCR não leu com segurança (classe C)
  ocrInterrompido: 'precisa-de-voce',
  competencia: 'precisa-de-voce', // mês que o documento não prova
  ocrConferir: 'para-conferir', // só linhas de classe B: leitura provável, conferência opcional
  revisaoSantander: 'para-conferir', // linhas incertas: o resto da fatura já entrou
  rendaPendenteQualificacao: 'para-conferir', // à vista/aluguel: o crédito só fica fora de Meus Proventos
  ativosSemClassificacao: 'para-conferir', // o valor aparece como "sem classificação"; nada bloqueia
  fluxosContaBtg: 'para-conferir', // só o que os documentos não provam; o resto já está resolvido
  pixTedMaterial: 'precisa-de-voce', //  (política v1): R$ 5 mil ou mais sem finalidade é decisão obrigatória — o resto da revisão em lote continua para conferir
  documentosRecusados: 'precisa-de-voce', // Nada do arquivo entrou; enquanto estiver aberto, nenhum mês é declarado completo
  extratosSobrepostos: 'precisa-de-voce', // Linhas de extrato fora dos totais até a pessoa decidir
  ativosDivergentes: 'para-conferir', // O que a pessoa informou continua valendo
  naturezasPagamento: 'para-conferir', // O valor já está nas Saídas; a resposta só esclarece a natureza
  creditosFaturaAmbiguos: 'precisa-de-voce', // O crédito fica fora de Entradas e Saídas (e o mês, parcial) até a pessoa decidir
  ativosSemTitular: 'precisa-de-voce',
  versoesDocumento: 'precisa-de-voce'
}

export interface DecisaoPendente {
  fonte: FonteDecisao
  nivel: NivelDecisao
  quantidade: number
  titulo: string
  detalhe: string
}

export interface DecisoesPendentes {
  estado: 'carregando' | 'pronto'
  /** Soma das contagens do PRIMEIRO nível ("Precisa de você") — é o que o selo da sidebar e a Home mostram. */
  total: number
  /** Soma das contagens do segundo nível ("Para conferir quando quiser"): nunca bloqueia nada nem entra no selo. */
  paraConferir: number
  /** Alguma fonte não pôde ser lida: nunca "Tudo certo". */
  incompleto: boolean
  decisoes: DecisaoPendente[]
}

const INICIAL: DecisoesPendentes = { estado: 'carregando', total: 0, paraConferir: 0, incompleto: false, decisoes: [] }

const plural = (n: number, um: string, varios: string) => (n === 1 ? um : varios)

async function ler<T>(chamada: (() => Promise<T>) | null): Promise<T | 'erro'> {
  if (chamada === null) return 'erro'
  try {
    return await chamada()
  } catch {
    return 'erro'
  }
}

/** Entradas já lidas (ou `'erro'` quando a fonte não pôde ser lida) — `comporDecisoes` não consulta nada. */
export interface FontesDecisao {
  competencias?: DocumentoSemCompetenciaIpc[] | 'erro'
  itens: ResumoPendencias | 'erro'
  santander: PendenciasVigenciaSantanderIpc | 'erro'
  itau: PendenciasFaturasItauIpc | 'erro'
  c6: PendenciasFaturaC6Ipc | 'erro'
  /** Revisões OCR pendentes. Ausente = a fonte não existe neste ambiente (testes); 'erro' = existe e não pôde ser lida. */
  ocr?: PendenciasOcrIpc | 'erro'
  /** OCR interrompido/falho sem resultado. Ausente = a fonte não existe neste ambiente; 'erro' = não pôde ser lida. */
  ocrInterrompido?: OcrInterrompidosIpc | 'erro'
  /** Conflitos de vigência da Conta Corrente BTG (QA-BTG-01). Ausente = a fonte não existe neste ambiente (testes); 'erro' = existe e não pôde ser lida. */
  btg?: PendenciasVigenciaBtgIpc | 'erro'
  /** Faturas Santander retidas que aguardam revisão/incorporação humana. Ausente = a fonte não existe neste ambiente; 'erro' = não pôde ser lida. */
  revisaoSantander?: PendenciasRevisaoSantanderIpc | 'erro'
  /** Renda BTG pendente de qualificação à vista/aluguel. Ausente = a fonte não existe neste ambiente; 'erro' = não pôde ser lida. */
  rendaPendenteQualificacao?: PendenciasQualificacaoRendaIpc | 'erro'
  /** S8 — ativos sem classificação (agrupados por ativo). Ausente = a fonte não existe neste ambiente; 'erro' = não pôde ser lida. */
  ativosSemClassificacao?: AtivosSemClassificacaoIpc | 'erro'
  /** S8 — movimentos da Conta BTG que ainda pedem decisão (sem prova documental). Ausente = a fonte não existe neste ambiente; 'erro' = não pôde ser lida. */
  fluxosContaBtg?: RevisaoFluxosContaIpc | 'erro'
  /** Revisão em lote: só a contagem de PIX/TED materiais sem finalidade é lida aqui. Ausente = a fonte não existe neste ambiente; 'erro' = não pôde ser lida. */
  revisaoLote?: RevisaoLoteParaSelo | 'erro'
  /** Documentos recusados ainda abertos. Ausente = a fonte não existe neste ambiente (testes); 'erro' = não pôde ser lida. */
  documentosRecusados?: DocumentosRecusadosIpc | 'erro'
  /** Extratos cuja sobreposição não fechou. Ausente = a fonte não existe neste ambiente (testes); 'erro' = não pôde ser lida. */
  extratosSobrepostos?: ExtratosSobrepostosIpc | 'erro'
  /** . Ausente = a fonte não existe neste ambiente (testes); 'erro' = não pôde ser lida. */
  ativosDivergentes?: AtivosDivergentesIpc | 'erro'
  /** . Ausente = a fonte não existe neste ambiente (testes); 'erro' = não pôde ser lida. */
  naturezasPagamento?: NaturezasPagamentoIpc | 'erro'
  /** . Ausente = a fonte não existe neste ambiente (testes); 'erro' = não pôde ser lida. */
  creditosFaturaAmbiguos?: CreditosFaturaAmbiguosIpc | 'erro'
  /** . Ausente = a fonte não existe neste ambiente (testes); 'erro' = não pôde ser lida. */
  ativosSemTitular?: AtivosSemTitularIpc | 'erro'
  /** . Ausente = a fonte não existe neste ambiente (testes); 'erro' = não pôde ser lida. */
  versoesDocumento?: VersoesDocumentoIpc | 'erro'
}

/**
 * Composição PURA das decisões a partir dos quatro contratos já lidos. É a única regra de contagem: o selo da sidebar, a Home e o
 * cabeçalho da tela de Pendências a compartilham — nunca duas contagens diferentes para a mesma coisa.
 */
export function comporDecisoes({ itens, santander, itau, c6, ocr, ocrInterrompido, competencias, btg, revisaoSantander, rendaPendenteQualificacao, ativosSemClassificacao, fluxosContaBtg, revisaoLote, documentosRecusados, extratosSobrepostos, ativosDivergentes, naturezasPagamento, creditosFaturaAmbiguos, ativosSemTitular, versoesDocumento }: FontesDecisao): DecisoesPendentes {
  const decisoes: Array<Omit<DecisaoPendente, 'nivel'>> = []
  let incompleto = false

  if (itens === 'erro') incompleto = true
  else if (itens.necessitaDecisao > 0) {
    const tipos = [...new Set(itens.grupos.map((g) => descricaoTipo(g.tipo)))]
    decisoes.push({
      fonte: 'itens',
      quantidade: itens.necessitaDecisao,
      titulo: `${itens.necessitaDecisao} ${plural(itens.necessitaDecisao, 'item aguarda', 'itens aguardam')} sua decisão`,
      detalhe: tipos.length > 0 ? `${tipos.join('; ')}.` : 'O Aureon não consegue resolver sozinho.'
    })
  }

  if (santander === 'erro' || santander.estado === 'erro') incompleto = true
  else {
    const n = santander.grupos.filter((g) => g.estado !== 'decidido').length
    if (n > 0) {
      decisoes.push({
        fonte: 'santander',
        quantidade: n,
        titulo: `${n} ${plural(n, 'mês de extratos Santander precisa', 'meses de extratos Santander precisam')} de decisão`,
        detalhe: 'O Aureon não escolheu qual extrato vale. Sua decisão não apaga nada.'
      })
    }
  }

  if (btg === 'erro' || (btg !== undefined && btg.estado === 'erro')) incompleto = true
  else if (btg !== undefined && btg.conflitos.length > 0) {
    const n = btg.conflitos.length
    decisoes.push({
      fonte: 'btg',
      quantidade: n,
      titulo: `${n} ${plural(n, 'extrato BTG está em conflito de versão e precisa', 'extratos BTG estão em conflito de versão e precisam')} de decisão`,
      detalhe: 'Nenhum é somado e os proventos dos períodos afetados ficam incompletos até a decisão.'
    })
  }

  if (itau === 'erro' || itau.estado === 'erro') incompleto = true
  else {
    const nGrupos = itau.grupos.filter((g) => g.estado !== 'decidido').length
    const nOcr = itau.correspondenciasOcr.filter((c) => c.estado === 'pendente').length
    // Fatura que ficou fora dos totais por falta de evidência também é decisão pendente (antes só aparecia numa linha recolhida).
    const nSemMes = itau.semResolucao.filter((d) => !d.mesInformado).length
    const n = nGrupos + nOcr + nSemMes
    if (n > 0) {
      decisoes.push({
        fonte: 'itau',
        quantidade: n,
        titulo: nGrupos + nOcr === 0 ? `${n} ${plural(n, 'fatura Itaú está fora dos totais', 'faturas Itaú estão fora dos totais')}` : `${n} ${plural(n, 'grupo de faturas Itaú precisa', 'grupos de faturas Itaú precisam')} de decisão`,
        detalhe: nGrupos + nOcr === 0 ? 'O documento não comprova o mês ou o cartão. Abra para informar o mês quando isso for possível.' :
          nOcr > 0
            ? 'Faturas do mesmo vencimento com conteúdo diferente, ou uma leitura assistida que pode ser a mesma fatura de outra importada: escolha qual vale.'
            : 'Faturas do mesmo vencimento com conteúdo diferente: escolha qual vale.'
      })
    }
  }

  if (c6 === 'erro' || c6.estado === 'erro') incompleto = true
  else {
    const n = c6.pendentes.length
    if (n > 0) {
      decisoes.push({
        fonte: 'c6',
        quantidade: n,
        titulo: `${n} ${plural(n, 'fatura C6 aguarda', 'faturas C6 aguardam')} o mês e se é a mesma fatura`,
        detalhe: 'O documento não comprova o mês ou tem versões repetidas: falta a sua declaração.'
      })
    }
  }

  if (ocrInterrompido === 'erro' || (ocrInterrompido !== undefined && ocrInterrompido.estado === 'erro')) incompleto = true
  else if (ocrInterrompido !== undefined) {
    const n = ocrInterrompido.documentos.filter((d) => d.estado !== 'em-andamento').length
    if (n > 0) {
      decisoes.push({
        fonte: 'ocrInterrompido',
        quantidade: n,
        titulo: `${n} ${plural(n, 'fatura não terminou', 'faturas não terminaram')} a leitura OCR`,
        detalhe: 'O Aureon foi fechado antes do fim. Nada foi perdido: retome a leitura ou reenvie o arquivo.'
      })
    }
  }

  if (ocr === 'erro' || (ocr !== undefined && ocr.estado === 'erro')) incompleto = true
  else if (ocr !== undefined) {
    // Documento com linha de classe C (não lida com segurança) precisa de você; só classe B é conferência opcional (D5: a classe A já entrou sozinha).
    const comC = ocr.documentos.filter((d) => d.resumo.classificacoes.C > 0).length
    const soB = ocr.documentos.length - comC
    if (comC > 0) {
      decisoes.push({
        fonte: 'ocr',
        quantidade: comC,
        titulo: `${comC} ${plural(comC, 'fatura tem linha que o Aureon não conseguiu ler com segurança', 'faturas têm linhas que o Aureon não conseguiu ler com segurança')}`,
        detalhe: 'As linhas de leitura segura já entraram. Para as demais, confirme o que está escrito na fatura.'
      })
    }
    if (soB > 0) {
      decisoes.push({
        fonte: 'ocrConferir',
        quantidade: soB,
        titulo: `${soB} ${plural(soB, 'fatura tem linhas para conferir', 'faturas têm linhas para conferir')}`,
        detalhe: 'A leitura é provável, mas só entra nos totais depois que você confirmar. Pode ser feito quando quiser.'
      })
    }
  }

  if (revisaoSantander === 'erro' || (revisaoSantander !== undefined && revisaoSantander.estado === 'erro')) incompleto = true
  else if (revisaoSantander !== undefined) {
    const n = revisaoSantander.documentos.length
    if (n > 0) {
      decisoes.push({
        fonte: 'revisaoSantander',
        quantidade: n,
        titulo: `${n} ${plural(n, 'fatura Santander tem linhas incertas para conferir', 'faturas Santander têm linhas incertas para conferir')}`,
        detalhe: 'As linhas de leitura segura já entraram nos totais. Só as incertas esperam você, quando quiser.'
      })
    }
  }

  if (rendaPendenteQualificacao === 'erro' || (rendaPendenteQualificacao !== undefined && rendaPendenteQualificacao.estado === 'erro')) incompleto = true
  else if (rendaPendenteQualificacao !== undefined) {
    const n = rendaPendenteQualificacao.pendentes.length
    if (n > 0) {
      decisoes.push({
        fonte: 'rendaPendenteQualificacao',
        quantidade: n,
        titulo: `${n} ${plural(n, 'crédito da Conta Corrente BTG precisa', 'créditos da Conta Corrente BTG precisam')} de qualificação (à vista ou aluguel)`,
        detalhe: 'O Aureon não escolhe pelo nome do ativo nem pela repetição do valor. Ficam fora de Meus Proventos até sua decisão, com evidência.'
      })
    }
  }

  if (ativosSemClassificacao === 'erro' || (ativosSemClassificacao !== undefined && ativosSemClassificacao.estado === 'erro')) incompleto = true
  else if (ativosSemClassificacao !== undefined) {
    const n = ativosSemClassificacao.ativos.length
    if (n > 0) {
      decisoes.push({
        fonte: 'ativosSemClassificacao',
        quantidade: n,
        titulo: `${n} ${plural(n, 'ativo sem classificação', 'ativos sem classificação')}`,
        detalhe: 'Uma decisão por ativo vale para todos os meses, titulares e fontes. Nada bloqueia: o valor aparece como "sem classificação".'
      })
    }
  }

  if (fluxosContaBtg === 'erro' || (fluxosContaBtg !== undefined && fluxosContaBtg.estado === 'erro')) incompleto = true
  else if (fluxosContaBtg !== undefined && fluxosContaBtg.estado === 'ok') {
    const n = fluxosContaBtg.resumo.semDecisao
    if (n > 0) {
      decisoes.push({
        fonte: 'fluxosContaBtg',
        quantidade: n,
        titulo: `${n} ${plural(n, 'movimento da Conta BTG', 'movimentos da Conta BTG')} sem prova nos documentos`,
        detalhe: 'Os movimentos que os documentos provam dos dois lados já foram resolvidos sozinhos. Estes ainda dependem de você, quando quiser.'
      })
    }
  }

  if (revisaoLote === 'erro' || (revisaoLote !== undefined && revisaoLote.estado === 'erro')) incompleto = true
  else if (revisaoLote !== undefined && revisaoLote.estado === 'ok') {
    const n = revisaoLote.resumo.pixTedMateriais?.quantidade ?? 0
    if (n > 0) {
      decisoes.push({
        fonte: 'pixTedMaterial',
        quantidade: n,
        titulo: `${n} PIX/TED de R$ 5 mil ou mais sem finalidade`,
        detalhe: 'O documento não diz para que serviram; pelo valor, a decisão é sua (os de valor menor ficam em "Sem finalidade", sem pressa). Os valores ficam no detalhamento.'
      })
    }
  }

  if (documentosRecusados === 'erro' || (documentosRecusados !== undefined && documentosRecusados.estado === 'erro')) incompleto = true
  else if (documentosRecusados !== undefined) {
    const lista = documentosRecusados.documentos
    const n = lista.length
    if (n > 0) {
      const por = (m: string) => lista.filter((d) => d.motivo === m).length
      const senha = por('senha')
      const formato = por('formato_invalido')
      const desconhecido = por('nao_reconhecido')
      const partes = [
        // O resumo não afirma que falta senha — há casos de senha cadastrada ainda não testada. O detalhe por documento fica na lista.
        senha > 0 ? `${senha} ${plural(senha, 'protegido', 'protegidos')} por senha` : null,
        formato > 0 ? `${formato} que não ${plural(formato, 'pôde ser lido', 'puderam ser lidos')}` : null,
        desconhecido > 0 ? `${desconhecido} não ${plural(desconhecido, 'reconhecido', 'reconhecidos')}` : null
      ].filter((p): p is string => p !== null)
      decisoes.push({
        fonte: 'documentosRecusados',
        quantidade: n,
        titulo: `${n} ${plural(n, 'documento foi recusado e precisa', 'documentos foram recusados e precisam')} de atenção`,
        detalhe: `${partes.join(', ')}. Nada deles entrou nos totais; enviar de novo e importar tira o aviso.`
      })
    }
  }

  if (extratosSobrepostos === 'erro' || (extratosSobrepostos !== undefined && extratosSobrepostos.estado === 'erro')) incompleto = true
  else if (extratosSobrepostos !== undefined && extratosSobrepostos.extratos.length > 0) {
    const n = extratosSobrepostos.extratos.length
    const linhas = extratosSobrepostos.extratos.reduce((s, e) => s + e.linhasRetidas, 0)
    decisoes.push({
      fonte: 'extratosSobrepostos',
      quantidade: n,
      titulo: `${n} ${plural(n, 'extrato sobreposto precisa', 'extratos sobrepostos precisam')} de decisão`,
      detalhe: `${linhas} ${plural(linhas, 'linha diferente ficou', 'linhas diferentes ficaram')} fora dos totais para não duplicar valores.`
    })
  }

  if (ativosDivergentes === 'erro' || (ativosDivergentes !== undefined && ativosDivergentes.estado === 'erro')) incompleto = true
  else if (ativosDivergentes !== undefined && ativosDivergentes.documentos.length > 0) {
    const n = ativosDivergentes.documentos.length
    decisoes.push({ fonte: 'ativosDivergentes', quantidade: n, titulo: `${n} ${plural(n, 'carteira diverge da posição XP', 'carteiras divergem da posição XP')}`, detalhe: 'O mês ou titular informado não bate com a posição XP. Nada foi corrigido sozinho.' })
  }

  if (naturezasPagamento === 'erro' || (naturezasPagamento !== undefined && naturezasPagamento.estado === 'erro')) incompleto = true
  else if (naturezasPagamento !== undefined && naturezasPagamento.abertos.length > 0) {
    const n = naturezasPagamento.abertos.length
    const meses = [...new Set(naturezasPagamento.abertos.map((b) => `${b.data.slice(5, 7)}/${b.data.slice(0, 4)}`))].join(', ')
    decisoes.push({ fonte: 'naturezasPagamento', quantidade: n, titulo: `${n} ${plural(n, 'boleto precisa', 'boletos precisam')} de esclarecimento`, detalhe: `Em ${meses}. O valor segue nas Saídas como está; responda quando quiser.` })
  }

  if (creditosFaturaAmbiguos === 'erro' || (creditosFaturaAmbiguos !== undefined && creditosFaturaAmbiguos.estado === 'erro')) incompleto = true
  else if (creditosFaturaAmbiguos !== undefined && creditosFaturaAmbiguos.abertos.length > 0) {
    const n = creditosFaturaAmbiguos.abertos.length
    decisoes.push({
      fonte: 'creditosFaturaAmbiguos',
      quantidade: n,
      titulo: `${n} ${plural(n, 'crédito de fatura precisa', 'créditos de fatura precisam')} de decisão`,
      detalhe: 'O documento não diz o que é este crédito, então ele fica fora de Entradas e Saídas e o mês aparece como parcial. O Aureon não presume que seja estorno.'
    })
  }

  if (ativosSemTitular === 'erro' || (ativosSemTitular !== undefined && ativosSemTitular.estado === 'erro')) incompleto = true
  else if (ativosSemTitular !== undefined && ativosSemTitular.documentos.length > 0) {
    const n = ativosSemTitular.documentos.length
    decisoes.push({ fonte: 'ativosSemTitular', quantidade: n, titulo: `${n} ${plural(n, 'carteira está sem titular', 'carteiras estão sem titular')}`, detalhe: 'Estes valores não entram no patrimônio de nenhum titular até você indicar de quem é a carteira.' })
  }

  if (versoesDocumento === 'erro' || (versoesDocumento !== undefined && versoesDocumento.estado === 'erro')) incompleto = true
  else if (versoesDocumento !== undefined && versoesDocumento.abertos.length > 0) {
    const n = versoesDocumento.abertos.length
    decisoes.push({ fonte: 'versoesDocumento', quantidade: n, titulo: `${n} ${plural(n, 'documento tem versões repetidas', 'documentos têm versões repetidas')}`, detalhe: 'Versões diferentes nunca são somadas. Escolha qual vale; a outra fica guardada.' })
  }

  if (competencias === 'erro') incompleto = true
  else if (competencias !== undefined) {
    const n = new Set(competencias.map((d) => d.documentoFisicoId)).size
    if (n > 0) decisoes.push({ fonte: 'competencia', quantidade: n, titulo: `${n} ${plural(n, 'documento aguarda', 'documentos aguardam')} o mês`, detalhe: 'Informe o mês no Patrimônio. O mês não é inferido do arquivo.' })
  }

  const comNivel: DecisaoPendente[] = decisoes.map((d) => ({ ...d, nivel: NIVEL_DA_FONTE[d.fonte] }))
  const soma = (nivel: NivelDecisao) => comNivel.filter((d) => d.nivel === nivel).reduce((s, d) => s + d.quantidade, 0)
  return { estado: 'pronto', total: soma('precisa-de-voce'), paraConferir: soma('para-conferir'), incompleto, decisoes: comNivel }
}

export async function lerCompetenciasPendentes(): Promise<DocumentoSemCompetenciaIpc[] | 'erro'> {
  const api = window.aureon?.patrimonio
  return ler(api?.documentosComCompetenciaPendente ? () => api.documentosComCompetenciaPendente() : null)
}

/**  (pós-homologação 2027): do que a revisão em lote o selo realmente usa. A revisão completa (`RevisaoLoteIpc`) também cabe aqui; o canal leve devolve só isto. */
export type RevisaoLoteParaSelo = { estado: 'erro' } | { estado: 'ok'; resumo: { pixTedMateriais?: { quantidade: number } } }

/** Canal leve (só a contagem); sem ele (ambientes antigos/testes) cai na revisão completa, com o mesmo número. */
async function lerRevisaoLoteParaSelo(api: Window['aureon'] | undefined): Promise<RevisaoLoteParaSelo | 'erro' | undefined> {
  if (api?.revisaoLote?.resumo) {
    const r = await ler(() => api.revisaoLote.resumo())
    if (r === 'erro') return r
    return r.estado === 'ok' ? { estado: 'ok', resumo: { pixTedMateriais: r.pixTedMateriais } } : { estado: 'erro' }
  }
  return api?.revisaoLote?.obter ? ler(() => api.revisaoLote.obter()) : undefined
}

export async function lerDecisoesPendentes(): Promise<DecisoesPendentes> {
  const api = (window as unknown as { aureon?: Window['aureon'] }).aureon
  const [itens, santander, itau, c6, ocr, ocrInterrompido, competencias, btg, revisaoSantander, rendaPendenteQualificacao, ativosSemClassificacao, fluxosContaBtg, revisaoLote, documentosRecusados, extratosSobrepostos, ativosDivergentes, naturezasPagamento, creditosFaturaAmbiguos, ativosSemTitular, versoesDocumento] = await Promise.all([
    ler(api?.pendencias?.resumo ? () => api.pendencias.resumo() : null),
    ler(api?.vigenciaSantander?.pendencias ? () => api.vigenciaSantander.pendencias() : null),
    ler(api?.faturasItau?.pendencias ? () => api.faturasItau.pendencias() : null),
    ler(api?.faturaC6?.pendencias ? () => api.faturaC6.pendencias() : null),
    // Só existe no app real; ambientes de teste sem a API simplesmente não têm esta fonte.
    api?.ocrAssistido?.pendentes ? ler(() => api.ocrAssistido.pendentes()) : Promise.resolve(undefined),
    api?.ocrAssistido?.interrompidos ? ler(() => api.ocrAssistido.interrompidos()) : Promise.resolve(undefined),
    lerCompetenciasPendentes(),
    api?.vigenciaBtg?.pendencias ? ler(() => api.vigenciaBtg.pendencias()) : Promise.resolve(undefined),
    api?.revisaoSantander?.pendentes ? ler(() => api.revisaoSantander.pendentes()) : Promise.resolve(undefined),
    api?.rendasRecebidas?.pendenciasQualificacao ? ler(() => api.rendasRecebidas.pendenciasQualificacao()) : Promise.resolve(undefined),
    api?.patrimonio?.listarAtivosSemClassificacao ? ler(() => api.patrimonio.listarAtivosSemClassificacao()) : Promise.resolve(undefined),
    api?.fluxosConta?.revisao ? ler(() => api.fluxosConta.revisao()) : Promise.resolve(undefined),
    lerRevisaoLoteParaSelo(api),
    api?.documentos?.recusados ? ler(() => api.documentos.recusados()) : Promise.resolve(undefined),
    api?.documentos?.extratosSobrepostos ? ler(() => api.documentos.extratosSobrepostos()) : Promise.resolve(undefined),
    api?.patrimonio?.ativosDivergentes ? ler(() => api.patrimonio.ativosDivergentes()) : Promise.resolve(undefined),
    api?.financeiro?.naturezasPagamento ? ler(() => api.financeiro.naturezasPagamento()) : Promise.resolve(undefined),
    api?.financeiro?.creditosFaturaAmbiguos ? ler(() => api.financeiro.creditosFaturaAmbiguos()) : Promise.resolve(undefined),
    api?.patrimonio?.ativosSemTitular ? ler(() => api.patrimonio.ativosSemTitular()) : Promise.resolve(undefined),
    api?.documentos?.versoes ? ler(() => api.documentos.versoes()) : Promise.resolve(undefined)
  ])
  return comporDecisoes({ itens, santander, itau, c6, ocr, ocrInterrompido, competencias, btg, revisaoSantander, rendaPendenteQualificacao, ativosSemClassificacao, fluxosContaBtg, revisaoLote, documentosRecusados, extratosSobrepostos, ativosDivergentes, naturezasPagamento, creditosFaturaAmbiguos, ativosSemTitular, versoesDocumento })
}

/**
 * Menu, tela e Radar pedem as MESMAS 13 fontes no mesmo instante a cada navegação, e o processo principal as atende uma a uma
 * (SQLite síncrono), atrasando cliques e rolagem. Quem pede enquanto uma leitura idêntica está em voo recebe essa mesma leitura — não há
 * cache: terminada a leitura, o próximo pedido relê tudo. `avisarPendenciasMudaram` descarta a leitura em voo.
 */
let leituraEmVoo: Promise<DecisoesPendentes> | null = null
export function lerDecisoesPendentesCompartilhada(): Promise<DecisoesPendentes> {
  if (leituraEmVoo) return leituraEmVoo
  const leitura = lerDecisoesPendentes().finally(() => {
    if (leituraEmVoo === leitura) leituraEmVoo = null
  })
  leituraEmVoo = leitura
  return leitura
}

export const EVENTO_PENDENCIAS_MUDARAM = 'aureon:pendencias-mudaram'
/** Chamar depois de qualquer ação que possa criar, adiar, resolver ou excluir uma pendência. */
export function avisarPendenciasMudaram(): void {
  leituraEmVoo = null // o que estava em voo pode ser anterior à mudança: quem ler agora começa do zero
  if (typeof window !== 'undefined') window.dispatchEvent(new Event(EVENTO_PENDENCIAS_MUDARAM))
}

/** A revisão em lote (e a faixa de Despesas) ouvem este evento para reler os grupos; quem muda classificação chama `avisarClassificacaoMudou`. */
export const EVENTO_CLASSIFICACAO_MUDOU = 'aureon:classificacao-mudou'
/**
 * Chamar depois de qualquer decisão que muda a classificação ou a natureza de um movimento (lote, desfazer, sugestões aceitas). Uma decisão dessas muda também
 * totais e contagens: além dos grupos da revisão em lote, o selo do menu, as listas de pendências e o grupo Despesas relêem.
 */
export function avisarClassificacaoMudou(): void {
  if (typeof window !== 'undefined') window.dispatchEvent(new Event(EVENTO_CLASSIFICACAO_MUDOU))
  avisarPendenciasMudaram()
}

/** `recarregarEm`: valor que, ao mudar, relê as fontes (ex.: a tela ativa — nunca mostra número obsoleto após resolver algo). */
export function useDecisoesPendentes(recarregarEm?: unknown): DecisoesPendentes {
  const [estado, setEstado] = useState<DecisoesPendentes>(INICIAL)
  // Qualquer ação que muda uma pendência (corrigir, adiar, excluir, resolver, importar) avisa por evento: o selo e a Home relêem na hora, sem trocar de tela.
  const [avisos, setAvisos] = useState(0)
  useEffect(() => {
    const ouvir = () => setAvisos((n) => n + 1)
    window.addEventListener(EVENTO_PENDENCIAS_MUDARAM, ouvir)
    return () => window.removeEventListener(EVENTO_PENDENCIAS_MUDARAM, ouvir)
  }, [])
  useEffect(() => {
    let cancelado = false
    void lerDecisoesPendentesCompartilhada().then((r) => {
      if (!cancelado) setEstado(r)
    })
    return () => {
      cancelado = true
    }
  }, [recarregarEm, avisos])
  return estado
}
