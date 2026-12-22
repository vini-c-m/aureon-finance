// Só de teste (-r no Electron): registra se a janela ficou visível antes ou depois da primeira pintura. Não altera o app.
const { app } = require('electron')
app.on('browser-window-created', (_e, win) => {
  let pintou = false
  win.prependOnceListener('ready-to-show', () => { pintou = true })
  const vigia = setInterval(() => {
    if (win.isDestroyed()) return clearInterval(vigia)
    if (!win.isVisible()) return
    clearInterval(vigia)
    process.stdout.write(`[janela] ficou-visivel primeiraPintura=${pintou}\n`)
  }, 1)
})
