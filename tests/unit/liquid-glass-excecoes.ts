/**
 * Exceções DOCUMENTADAS ao Liquid Glass (contrato único: o teste unitário de cobertura estática e o E2E de botões leem esta lista).
 * O vidro é para BOTÕES com aparência de botão (primário/secundário). Estas classes são outra coisa e têm estilo próprio, com estados próprios
 * (hover, foco, selecionado, pressionado), por isso NÃO levam vidro — aplicar vidro nelas as faria parecer botões e quebraria a leitura de cartão/aba/filtro.
 * Incluir uma classe aqui exige o motivo. Botão novo com aparência de botão NÃO entra aqui: entra em liquid-glass.css.
 */
export interface ExcecaoVidro {
  /** Classe do <button> (sem o ponto). */
  classe: string
  categoria: 'grafico' | 'superficie-clicavel' | 'acao-em-cartao' | 'tecla' | 'link-discreto' | 'componente-de-terceiros'
  motivo: string
}

export const EXCECOES_VIDRO: ExcecaoVidro[] = [
  { classe: 'donut__item', categoria: 'grafico', motivo: 'legenda do donut: parte do gráfico (gráficos ficam intocados)' },
  { classe: 'catbar__seg', categoria: 'grafico', motivo: 'segmento da barra de categorias de Movimentações (parte de gráfico)' },
  { classe: 'cal__dia', categoria: 'grafico', motivo: 'célula do calendário de gastos: intensidade por dia, com estados próprios por cor/borda/hachura' },
  { classe: 'abertura__esqueci', categoria: 'link-discreto', motivo: 'ação em forma de link ("Esqueci meu PIN"/"Voltar") dentro do card de vidro da tela inicial' },
  { classe: 'al__item', categoria: 'superficie-clicavel', motivo: 'linha de "o que mudou": linha-cartão inteira clicável, com fundo e borda de cartão' },
  { classe: 'rdr__item', categoria: 'superficie-clicavel', motivo: 'linha do radar de pendências: linha-cartão inteira clicável (borda destaca no hover/foco)' },
  { classe: 'pc-card', categoria: 'superficie-clicavel', motivo: 'cartão de resumo da Central de Pendências: superfície clicável com realce e `aria-current`' },
  { classe: 'ic', categoria: 'superficie-clicavel', motivo: 'cartão de insight da Home: superfície clicável com halo próprio (::before) no hover' },
  { classe: 'hb-zz5-a', categoria: 'componente-de-terceiros', motivo: 'linha da lista acessível do Ticker Vertical (Hyperblur) do Patrimônio: linha de letreiro clicável (aparece no lugar do letreiro ao receber foco), com realce de linha próprio; não é botão de ação' },
  { classe: 'bc__cta', categoria: 'acao-em-cartao', motivo: 'pílula "ver detalhes" sobreposta ao cartão do painel: fundo escuro translúcido próprio para legibilidade sobre o gráfico' },
  { classe: 'lembrete__abrir', categoria: 'superficie-clicavel', motivo: 'o texto inteiro do balão de lembrete é clicável; o balão já tem superfície e borda próprias' },
  { classe: 'lembrete__fechar', categoria: 'tecla', motivo: '"×" discreto do balão de lembrete: não é botão de ação' },
  { classe: 'cat-icone', categoria: 'acao-em-cartao', motivo: 'lápis/lixeira discretos da linha de categoria: ícone sem superfície em repouso, com realce próprio ao pairar' },
  { classe: 'cat-grupo__titulo', categoria: 'superficie-clicavel', motivo: 'cabeçalho do grupo de categorias: a superfície é o cartão; abre e fecha a lista' },
  { classe: 'paleta__fechar', categoria: 'tecla', motivo: 'indicação de tecla "Esc ×" da paleta Ctrl+K: aparência de tecla, não de botão de ação' }
]

/**
 * Controles da Central de Pendências cujos <button> não têm classe e são estilizados pelo contêiner e que NÃO levam vidro:
 *  - `[data-testid^="pc-ir-"]`: atalho "abrir" dentro do cartão-resumo de cada aba (a superfície é o cartão);
 *  - `.pc-rank button`: linhas de barra do ranking "Por origem"/"Por natureza" (parte de gráfico, filtram ao clicar).
 * (As abas `pc-aba`, os filtros `.pc-seg` e o `fluxo-chip` LEVAM vidro em liquid-glass.css, no mesmo padrão das abas e alternadores do restante do app.)
 */
export const SELETOR_CONTROLES_PENDENCIAS = '[data-testid^="pc-ir-"], .pc-rank button'
