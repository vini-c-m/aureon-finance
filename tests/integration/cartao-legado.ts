import { createHash } from 'node:crypto'
import type { OpenedDatabase } from '../../app/persistence/database.js'

/**
 * O banco como a versão anterior do extrator o deixava: cartão/titular por COLUNA nos três estágios (registro, item proposto, entidade definitiva) e nenhuma
 * evidência de subtotal/correção no registro. Reescreve o que a extração atual gravou a partir de `cartaoPorColuna`/`titularPorColuna`. Devolve quantos
 * itens propostos voltaram a ter o cartão por coluna.
 */
export function emularEstadoAntigoDoCartao(o: OpenedDatabase): number {
  const linhas = o.sqlite
    .prepare("SELECT re.id id, json_extract(re.payload_json,'$.cartaoPorColuna') c, json_extract(re.payload_json,'$.titularPorColuna') t FROM registro_extraido re WHERE re.tipo = 'santander-fatura-lancamento'")
    .all() as { id: number; c: string | null; t: string | null }[]
  let itens = 0
  for (const l of linhas) {
    if (l.c !== null) {
      const set = "json_set(payload_json, '$.cartaoObservado', ?, '$.titularObservado', ?)"
      o.sqlite.prepare(`UPDATE registro_extraido SET payload_json = ${set} WHERE id = ?`).run(l.c, l.t, l.id)
      itens += o.sqlite.prepare(`UPDATE item_proposto SET payload_json = ${set} WHERE registro_extraido_id = ?`).run(l.c, l.t, l.id).changes
      o.sqlite.prepare(`UPDATE entidade_definitiva SET payload_json = ${set} WHERE item_proposto_id IN (SELECT id FROM item_proposto WHERE registro_extraido_id = ?)`).run(l.c, l.t, l.id)
    }
    o.sqlite.prepare("UPDATE registro_extraido SET payload_json = json_remove(payload_json, '$.subtotalDoCartao', '$.cartaoPorColuna', '$.titularPorColuna') WHERE id = ?").run(l.id)
  }
  return itens
}

/** Fotografia (hash por tabela) de todas as tabelas, exceto as ignoradas — para provar que uma operação não tocou em mais nada. */
export function retratoDasTabelas(o: OpenedDatabase, ignorar: readonly string[] = []): Record<string, string> {
  const nomes = (o.sqlite.prepare("SELECT name FROM sqlite_master WHERE type='table' AND name NOT LIKE 'sqlite_%' ORDER BY name").all() as { name: string }[]).map((t) => t.name)
  const r: Record<string, string> = {}
  for (const t of nomes.filter((n) => !ignorar.includes(n))) r[t] = createHash('sha256').update(JSON.stringify(o.sqlite.prepare(`SELECT * FROM "${t}" ORDER BY rowid`).all())).digest('hex')
  return r
}
