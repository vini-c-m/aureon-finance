import { describe, expect, it } from 'vitest'
import { decidirIdentificacaoAtivos, lerNomeAtivos, normalizarPrimeiroNome, type EvidenciaXp } from '../../../app/domain/identificacao-ativos'

const xp = (titularObservado: string, dataPosicao: string): EvidenciaXp => ({ titularObservado, dataPosicao })

describe('leitura do nome da planilha Ativos', () => {
  it('lê primeiro nome e dia-mês, sem caixa nem acento', () => {
    expect(lerNomeAtivos('Ativos Carlos 28-02.xls')).toEqual({ primeiroNome: 'carlos', dia: 28, mes: 2 })
    expect(lerNomeAtivos('ativos MARINA 31-03.xlsx')).toEqual({ primeiroNome: 'marina', dia: 31, mes: 3 })
    expect(normalizarPrimeiroNome(' Marina ')).toBe('marina')
  })
  it('nome fora do padrão ou data impossível não é reconhecido (nunca presume)', () => {
    for (const n of ['Planilha 28-02.xls', 'Ativos 28-02.xls', 'Ativos Carlos.xls', 'Ativos Carlos 32-02.xls', 'Ativos Carlos 10-13.xls', 'BTG Carlos 28-02.xlsx', '', null, undefined]) {
      expect(lerNomeAtivos(n as string)).toBeNull()
    }
  })
})

describe('decisão: o nome do arquivo é hipótese, o conteúdo XP é a prova', () => {
  const nome = lerNomeAtivos('Ativos Carlos 28-02.xls')
  const carlos = 'CARLOS ALBERTO EXEMPLO DA SILVA'
  const marina = 'MARINA EXEMPLO DA SILVA'

  it('identifica titular (nome COMPLETO do XP) e mês/ano do conteúdo quando tudo é consistente', () => {
    const d = decidirIdentificacaoAtivos(nome, [xp(carlos, '2026-02-28'), xp(carlos, '2026-03-31'), xp(marina, '2026-02-28')])
    expect(d).toEqual({ tipo: 'identificado', titular: carlos, ano: 2026, mes: 2 })
  })
  it('a separação entre os titulares se mantém: Marina nunca recebe o titular de Carlos e vice-versa', () => {
    const evidencias = [xp(carlos, '2026-02-28'), xp(marina, '2026-02-28')]
    expect(decidirIdentificacaoAtivos(lerNomeAtivos('Ativos Marina 28-02.xls'), evidencias)).toMatchObject({ tipo: 'identificado', titular: marina })
    expect(decidirIdentificacaoAtivos(lerNomeAtivos('Ativos Carlos 28-02.xls'), evidencias)).toMatchObject({ tipo: 'identificado', titular: carlos })
  })
  it('sem XP do mesmo primeiro nome: não decide (espera a evidência chegar)', () => {
    expect(decidirIdentificacaoAtivos(nome, [xp(marina, '2026-02-28')])).toEqual({ tipo: 'sem-evidencia-xp', motivo: 'titular' })
    expect(decidirIdentificacaoAtivos(nome, [])).toEqual({ tipo: 'sem-evidencia-xp', motivo: 'titular' })
  })
  it('titular com XP, mas nenhuma posição naquele dia-mês: não decide', () => {
    expect(decidirIdentificacaoAtivos(nome, [xp(carlos, '2026-03-31'), xp(carlos, '2026-04-30')])).toEqual({ tipo: 'sem-evidencia-xp', motivo: 'data' })
    expect(decidirIdentificacaoAtivos(nome, [xp(carlos, '2026-02-27')])).toEqual({ tipo: 'sem-evidencia-xp', motivo: 'data' })
  })
  it('dois titulares com o mesmo primeiro nome: ambiguidade real, nunca escolhe', () => {
    expect(decidirIdentificacaoAtivos(nome, [xp(carlos, '2026-02-28'), xp('CARLOS OUTRO NOME', '2026-02-28')])).toEqual({ tipo: 'ambiguo', motivo: 'titulares' })
  })
  it('o mesmo dia-mês em anos diferentes: ano ambíguo, nunca presume', () => {
    expect(decidirIdentificacaoAtivos(nome, [xp(carlos, '2025-02-28'), xp(carlos, '2026-02-28')])).toEqual({ tipo: 'ambiguo', motivo: 'anos' })
  })
  it('várias posições XP do mesmo titular/dia (mesmo ano) não são ambiguidade', () => {
    expect(decidirIdentificacaoAtivos(nome, [xp(carlos, '2026-02-28'), xp(`  ${carlos}  `, '2026-02-28')])).toMatchObject({ tipo: 'identificado', ano: 2026 })
  })
  it('nome do arquivo não reconhecido não decide', () => {
    expect(decidirIdentificacaoAtivos(null, [xp(carlos, '2026-02-28')])).toEqual({ tipo: 'nome-nao-reconhecido' })
  })
  it('data da evidência malformada é ignorada', () => {
    expect(decidirIdentificacaoAtivos(nome, [xp(carlos, '28/02/2026')])).toEqual({ tipo: 'sem-evidencia-xp', motivo: 'data' })
  })
})
