// Screenshots of every tab, for docs/screenshots/. Run against a demo server so they show made-up data only:
//   python3 aios.py --demo --port 7797 --no-open &
//   PLAYWRIGHT_DIR=<a node_modules folder that holds playwright> node tools/screenshots.mjs http://127.0.0.1:7797 docs/screenshots [1920x1080]
// PLAYWRIGHT_CHANNEL=chrome uses the installed Chrome instead of Playwright's own browser. Prints the console errors it saw per tab.
import { createRequire } from 'module'
const require = createRequire((process.env.PLAYWRIGHT_DIR || '').replace(/\/?$/, '/'))
const { chromium } = require('playwright')

const [BASE, DIR, SIZE = '1920x1080'] = process.argv.slice(2)
const [w, h] = SIZE.split('x').map(Number)
const TABS = ['home', 'needs', 'orbit', 'vault', 'jobs']
const browser = await chromium.launch({ headless: true, ...(process.env.PLAYWRIGHT_CHANNEL ? { channel: process.env.PLAYWRIGHT_CHANNEL } : {}) })
const out = {}
try {
  for (const tab of TABS) {
    const ctx = await browser.newContext({ viewport: { width: w, height: h }, deviceScaleFactor: 1 })
    const page = await ctx.newPage()
    const errors = []
    page.on('console', (m) => { if (m.type() === 'error') errors.push(m.text().slice(0, 200)) })
    page.on('pageerror', (e) => errors.push('pageerror: ' + String(e).slice(0, 200)))
    await page.goto(BASE + '/aios/#' + tab)
    await page.waitForSelector('#p-' + tab + '.on', { timeout: 15000 })
    const frame = page.frames().find((f) => f.url().includes('/aios/panel/'))
    if (frame) {
      await frame.waitForLoadState('load')
      await frame.waitForFunction(() => { const s = document.getElementById('status'); return s && /\d/.test(s.textContent) }, null, { timeout: 30000 }).catch(() => {})
    }
    await page.waitForTimeout(frame ? (tab === 'vault' ? 9000 : 5000) : 1500)
    const file = `${DIR}/${tab}.png`
    await page.screenshot({ path: file })
    out[tab] = { file, errors }
    await ctx.close()
  }
} finally {
  await browser.close()
}
console.log(JSON.stringify(out, null, 1))
