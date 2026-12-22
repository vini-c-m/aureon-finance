/**
 * Gera os ativos do logo oficial do Aureon a partir do arquivo original aprovado (somente leitura — o original nunca é alterado).
 * Uso: node scripts/gerar-icones-aureon.mjs "<caminho do PNG original>"
 * Só recorta a margem externa e deixa os cantos fora da moldura transparentes; NÃO redesenha nem recolore o logo.
 * Saídas: assets/branding/{aureon-logo-original.png, aureon-logo-1024.png, icon.png, icon.ico} e app/renderer/src/assets/aureon-logo-{64,128}.png
 */
import { createCanvas, loadImage } from '@napi-rs/canvas'
import { copyFileSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import path from 'node:path'

const origem = process.argv[2]
if (!origem) { console.error('informe o caminho do PNG original'); process.exit(1) }
const raiz = path.resolve(import.meta.dirname, '..')
const marca = path.join(raiz, 'assets', 'branding')
const ui = path.join(raiz, 'app', 'renderer', 'src', 'assets')
mkdirSync(marca, { recursive: true }); mkdirSync(ui, { recursive: true })

const bytes = readFileSync(origem)
copyFileSync(origem, path.join(marca, 'aureon-logo-original.png')) // cópia preservada; o arquivo do usuário não é tocado
const img = await loadImage(bytes)
const base = createCanvas(img.width, img.height); const bg = base.getContext('2d'); bg.drawImage(img, 0, 0)
const dados = bg.getImageData(0, 0, img.width, img.height).data
const px = (x, y) => { const i = (y * img.width + x) * 4; return [dados[i], dados[i + 1], dados[i + 2]] }
const fundo = px(5, 5)
const dif = (x, y) => { const p = px(x, y); return Math.abs(p[0] - fundo[0]) + Math.abs(p[1] - fundo[1]) + Math.abs(p[2] - fundo[2]) }
const meioY = img.height >> 1, meioX = img.width >> 1
let esq = 0, dir = img.width - 1, topo = 0, base_ = img.height - 1
for (let x = 0; x < img.width; x++) if (dif(x, meioY) > 40) { esq = x; break }
for (let x = img.width - 1; x >= 0; x--) if (dif(x, meioY) > 40) { dir = x; break }
for (let y = 0; y < img.height; y++) if (dif(meioX, y) > 40) { topo = y; break }
for (let y = img.height - 1; y >= 0; y--) if (dif(meioX, y) > 40) { base_ = y; break }
const lado = Math.max(dir - esq, base_ - topo) + 1
const cx = (esq + dir) / 2, cy = (topo + base_) / 2
const sx = Math.round(cx - lado / 2), sy = Math.round(cy - lado / 2)
console.log('moldura detectada', { esq, dir, topo, base: base_, lado })

const RAIO = 0.235 // raio do canto / lado (medido no original)
const recorte = (tam) => {
  const c = createCanvas(tam, tam); const g = c.getContext('2d')
  const r = tam * RAIO
  g.beginPath(); g.roundRect(0.5, 0.5, tam - 1, tam - 1, r); g.clip() // máscara 0,5px para dentro: tira o resto do fundo escuro dos cantos
  g.imageSmoothingEnabled = true; g.imageSmoothingQuality = 'high'
  g.drawImage(img, sx, sy, lado, lado, 0, 0, tam, tam)
  return c
}
// redução em etapas (metade a metade) a partir de 1024, para não serrilhar nos tamanhos pequenos
const mestre = recorte(1024)
const reduzir = (alvo) => {
  let atual = mestre, tam = 1024
  while (tam / 2 >= alvo) { const prox = createCanvas(tam / 2, tam / 2); const g = prox.getContext('2d'); g.imageSmoothingEnabled = true; g.imageSmoothingQuality = 'high'; g.drawImage(atual, 0, 0, tam / 2, tam / 2); atual = prox; tam /= 2 }
  if (tam !== alvo) { const prox = createCanvas(alvo, alvo); const g = prox.getContext('2d'); g.imageSmoothingEnabled = true; g.imageSmoothingQuality = 'high'; g.drawImage(atual, 0, 0, alvo, alvo); atual = prox }
  return atual
}
const png = (c) => c.toBuffer('image/png')
writeFileSync(path.join(marca, 'aureon-logo-1024.png'), png(mestre))
writeFileSync(path.join(marca, 'icon.png'), png(reduzir(512)))
writeFileSync(path.join(ui, 'aureon-logo-64.png'), png(reduzir(64)))
writeFileSync(path.join(ui, 'aureon-logo-128.png'), png(reduzir(128)))

// ICO válido (cabeçalho ICONDIR + entradas ICONDIRENTRY + dados PNG), 16..256
const tamanhos = [16, 24, 32, 48, 64, 128, 256]
const imagens = tamanhos.map((t) => png(reduzir(t)))
const cab = Buffer.alloc(6); cab.writeUInt16LE(0, 0); cab.writeUInt16LE(1, 2); cab.writeUInt16LE(tamanhos.length, 4)
let offset = 6 + 16 * tamanhos.length
const entradas = tamanhos.map((t, i) => {
  const e = Buffer.alloc(16)
  e.writeUInt8(t === 256 ? 0 : t, 0); e.writeUInt8(t === 256 ? 0 : t, 1); e.writeUInt8(0, 2); e.writeUInt8(0, 3)
  e.writeUInt16LE(1, 4); e.writeUInt16LE(32, 6); e.writeUInt32LE(imagens[i].length, 8); e.writeUInt32LE(offset, 12)
  offset += imagens[i].length
  return e
})
writeFileSync(path.join(marca, 'icon.ico'), Buffer.concat([cab, ...entradas, ...imagens]))
console.log('ok:', ['aureon-logo-original.png', 'aureon-logo-1024.png', 'icon.png', 'icon.ico'].join(', '))
