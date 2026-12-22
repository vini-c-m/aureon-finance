/**
 * Conferência obrigatória do extrato Santander contra os saldos diários IMPRESSOS no próprio documento (auditoria forense Pacote 3, F01).
 *
 * O extrato imprime o saldo na última linha de cada dia. Entre dois saldos impressos consecutivos, a soma dos lançamentos lidos TEM de ser
 * exatamente a diferença dos dois saldos; se não for, ao menos um lançamento foi perdido, duplicado ou lido com valor/sinal errado, e o documento
 * não pode ser declarado organizado. É prova interna ao documento: não depende de outro extrato, de nome de arquivo nem de heurística.
 *
 * Limite honesto: o extrato não traz saldo de abertura. As linhas ANTES do primeiro saldo impresso (normalmente o primeiro dia) só poderiam ser
 * conferidas contra o fechamento do extrato anterior; aqui ficam declaradas em `linhasAntesDoPrimeiroSaldo` — nunca tratadas como conferidas.
 */

export interface PontoSaldoImpresso {
  /** Índice (0-based, ordem do documento) do lançamento em cuja linha o saldo foi impresso. */
  indiceRegistro: number
  data: string
  saldoCentavos: number
}

export interface DivergenciaSaldoDiario {
  data: string
  indiceRegistro: number
  esperadoCentavos: number
  impressoCentavos: number
  /** impresso − esperado: negativo = faltam entradas/sobram saídas na leitura; positivo = o inverso. */
  diferencaCentavos: number
}

export type ConferenciaSaldosSantander =
  | {
      estado: 'conferida'
      pontosVerificados: number
      linhasAntesDoPrimeiroSaldo: number
      /** Saldo implícito antes do primeiro lançamento (primeiro saldo impresso − soma até ele): serve à futura conferência de continuidade entre extratos. */
      aberturaImplicitaCentavos: number
      fechamentoCentavos: number
    }
  | { estado: 'divergente'; divergencias: DivergenciaSaldoDiario[]; pontosVerificados: number }
  | { estado: 'nao-conferivel'; motivo: 'menos-de-dois-saldos-impressos' | 'lancamentos-apos-o-ultimo-saldo' | 'sem-lancamentos' }

export function paraCentavosInteiros(valor: number): number {
  return Math.round(valor * 100)
}

export function conferirSaldosDiarios(valoresCentavos: readonly number[], pontos: readonly PontoSaldoImpresso[], datas: readonly string[]): ConferenciaSaldosSantander {
  if (valoresCentavos.length === 0) return { estado: 'nao-conferivel', motivo: 'sem-lancamentos' }
  const ordenados = [...pontos].sort((a, b) => a.indiceRegistro - b.indiceRegistro)
  if (ordenados.length < 2) return { estado: 'nao-conferivel', motivo: 'menos-de-dois-saldos-impressos' }
  const ultimo = ordenados[ordenados.length - 1]!
  if (ultimo.indiceRegistro !== valoresCentavos.length - 1) return { estado: 'nao-conferivel', motivo: 'lancamentos-apos-o-ultimo-saldo' }

  const primeiro = ordenados[0]!
  let somaAteOPrimeiro = 0
  for (let i = 0; i <= primeiro.indiceRegistro; i++) somaAteOPrimeiro += valoresCentavos[i]!

  const divergencias: DivergenciaSaldoDiario[] = []
  for (let k = 1; k < ordenados.length; k++) {
    const anterior = ordenados[k - 1]!
    const atual = ordenados[k]!
    let soma = 0
    for (let i = anterior.indiceRegistro + 1; i <= atual.indiceRegistro; i++) soma += valoresCentavos[i]!
    const esperado = anterior.saldoCentavos + soma
    if (esperado !== atual.saldoCentavos) {
      divergencias.push({
        data: datas[atual.indiceRegistro] ?? atual.data,
        indiceRegistro: atual.indiceRegistro,
        esperadoCentavos: esperado,
        impressoCentavos: atual.saldoCentavos,
        diferencaCentavos: atual.saldoCentavos - esperado
      })
    }
  }
  if (divergencias.length > 0) return { estado: 'divergente', divergencias, pontosVerificados: ordenados.length - 1 }
  return {
    estado: 'conferida',
    pontosVerificados: ordenados.length - 1,
    linhasAntesDoPrimeiroSaldo: primeiro.indiceRegistro + 1,
    aberturaImplicitaCentavos: primeiro.saldoCentavos - somaAteOPrimeiro,
    fechamentoCentavos: ultimo.saldoCentavos
  }
}
