import type { ProvaClassificacaoGrupoIpc, ProvaClassificacaoPatrimonialIpc } from '../../../application/ipc-contract'
import { Explicacao } from '../comunicacao/Explicacao'

/**
 * Prova documental da CLASSE das posições: quantas posições têm a classe do instrumento comprovada pelos próprios documentos × quantas dependem só da
 * categoria que o Aureon aplicou. Só leitura: nada aqui classifica, reclassifica nem altera valor; só contagens, nenhum valor. "Classe comprovada"
 * (o que o documento declara) é diferente de "categoria" (o par da sua taxonomia): a categoria continua sendo a que você aprovou.
 */
function Linha({ rotulo, grupo, testid, cor }: { rotulo: string; grupo: ProvaClassificacaoGrupoIpc; testid: string; cor: string }) {
  return (
    <tr data-testid={testid}>
      <td>
        <span className={`pat-prova-classe__ponto pat-prova-classe__ponto--${cor}`} aria-hidden="true" />
        {rotulo}
      </td>
      <td>{grupo.posicoes}</td>
      <td>{grupo.ativos}</td>
    </tr>
  )
}

/**
 * Barra empilhada das cinco situações. As situações são exclusivas e cobrem todas as posições (prova-classificacao-patrimonial.ts)
 * se a soma das contagens não bater com o total, a barra não é desenhada — nunca se completa uma imagem com dado que não existe.
 */
function BarraProva({ prova }: { prova: ProvaClassificacaoPatrimonialIpc }) {
  const partes = [
    { cor: 'duas', n: prova.provadaDuasFontes.posicoes },
    { cor: 'uma', n: prova.provadaUmaFonte.posicoes },
    { cor: 'sem', n: prova.semProva.posicoes },
    { cor: 'conflito', n: prova.conflito.posicoes },
    { cor: 'divergente', n: prova.categoriaDivergente.posicoes }
  ]
  if (partes.reduce((s, p) => s + p.n, 0) !== prova.totalPosicoes) return null
  return (
    <div className="pat-prova-classe__barra" aria-hidden="true" data-testid="prova-classificacao-barra">
      {partes.filter((p) => p.n > 0).map((p) => (
        <span key={p.cor} className={`pat-prova-classe__parte pat-prova-classe__ponto--${p.cor}`} style={{ flexGrow: p.n }} />
      ))}
    </div>
  )
}

export function ProvaClassificacao({ prova }: { prova: ProvaClassificacaoPatrimonialIpc | undefined }) {
  if (!prova || prova.totalPosicoes === 0) return null
  const comprovadas = prova.provadaDuasFontes.posicoes + prova.provadaUmaFonte.posicoes
  return (
    <section className="modulo pat-prova-classe" data-testid="prova-classificacao" aria-label="Prova documental da classe dos ativos">
      <div className="modulo__cab">
        <h2>Classe comprovada por documento</h2>
        <span className="modulo__leg">
          {comprovadas} de {prova.totalPosicoes} posições
        </span>
      </div>
      <BarraProva prova={prova} />
      <p className="modulo__nota" data-testid="prova-classificacao-nota">
        A categoria continua sendo a que você aprovou; “sem prova” não quer dizer errada, só que nenhum documento a confirma.
        <Explicacao rotulo="O que é classe comprovada">
          <p>“Comprovada” significa que o próprio documento declara a classe do ativo (bloco do BTG, tipo da planilha, classe do XP, indexador impresso).</p>
          <p>Só contagens: nenhum valor é somado aqui.</p>
        </Explicacao>
      </p>
      <table className="ver-detalhes__tabela">
        <thead>
          <tr>
            <th>Situação</th>
            <th>Posições</th>
            <th>Ativos</th>
          </tr>
        </thead>
        <tbody>
          <Linha rotulo="Comprovada por duas fontes" grupo={prova.provadaDuasFontes} testid="prova-duas" cor="duas" />
          <Linha rotulo="Comprovada por uma fonte" grupo={prova.provadaUmaFonte} testid="prova-uma" cor="uma" />
          <Linha rotulo="Sem prova documental" grupo={prova.semProva} testid="prova-sem" cor="sem" />
          <Linha rotulo="Fontes em conflito (decisão sua)" grupo={prova.conflito} testid="prova-conflito" cor="conflito" />
          <Linha rotulo="Categoria incoerente com a classe comprovada" grupo={prova.categoriaDivergente} testid="prova-divergente" cor="divergente" />
        </tbody>
      </table>
      {prova.opcoesBtg && (
        <p className="modulo__nota" data-testid="prova-opcoes-btg">
          Opções da planilha confirmadas pelo extrato BTG: <b>{prova.opcoesBtg.pareadas}</b> de {prova.opcoesBtg.posicoesAtivos}.
          {prova.opcoesBtg.divergentes > 0 && <> {prova.opcoesBtg.divergentes} têm o mesmo código com tipo, posição ou quantidade diferentes e não foram pareadas.</>}
          {prova.opcoesBtg.semPar > 0 && <> {prova.opcoesBtg.semPar} sem correspondência comprovada: seguem comprovadas só pela planilha.</>} O extrato BTG
          não entra no patrimônio informado nem muda valores.
          <Explicacao rotulo="Como as opções são conferidas">
            <p>Uma opção é confirmada quando o extrato BTG tem o mesmo titular e mês, código, tipo, posição e quantidade.</p>
            <p>“Sem correspondência” quer dizer extrato BTG ausente ou série não listada nele. O extrato BTG é uma fonte de conferência.</p>
          </Explicacao>
        </p>
      )}
    </section>
  )
}
