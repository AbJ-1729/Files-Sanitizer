import { mkdir, readdir, readFile, rm, stat, writeFile } from 'node:fs/promises'
import { setTimeout as delay } from 'node:timers/promises'
import path from 'node:path'
import puppeteer from 'puppeteer-core'
import { inspectPdf } from '../src/inspect-pdf.js'
import { inspectJpeg } from '../src/inspect-jpeg.js'
import { verifyJpeg, verifyPdf } from '../src/report.js'

const base = process.env.APP_URL || 'http://127.0.0.1:4173'
const headless = process.env.HEADLESS !== '0'
const slow = process.env.SLOW === '1'
const downloadDir = process.env.DOWNLOAD_DIR || '/tmp/flat-copy-downloads'
const shotDir = process.env.SHOT_DIR || ''

async function waitForDownload(dir, started) {
  const deadline = Date.now() + 8000
  while (Date.now() < deadline) {
    const names = await readdir(dir)
    const fresh = []
    for (const name of names) {
      if (name.endsWith('.crdownload') || name.endsWith('.tmp')) continue
      const info = await stat(path.join(dir, name))
      if (info.mtimeMs >= started - 500) fresh.push({ name, mtime: info.mtimeMs })
    }
    fresh.sort((a, b) => b.mtime - a.mtime)
    if (fresh.length) return path.join(dir, fresh[0].name)
    await delay(100)
  }
  throw new Error('download did not arrive')
}

async function samplePixel(page, x, y) {
  return page.evaluate(([sx, sy]) => {
    const image = document.querySelector('#preview img')
    const canvas = document.createElement('canvas')
    canvas.width = image.naturalWidth
    canvas.height = image.naturalHeight
    const context = canvas.getContext('2d')
    context.drawImage(image, 0, 0)
    return Array.from(context.getImageData(sx, sy, 1, 1).data)
  }, [x, y])
}

function assertRed(pixel, label) {
  const [r, g, b] = pixel
  if (!(r > 110 && g < 100 && b < 90)) {
    throw new Error(`${label} pixel was ${pixel.join(',')}, expected the red block`)
  }
}

async function shot(page, name) {
  if (!shotDir) return
  await page.screenshot({ path: path.join(shotDir, name), fullPage: true })
}

async function runCase(page, { input, fileName, expectText, pixel, verify }) {
  const started = Date.now()
  const chooser = await page.$('#file')
  await chooser.uploadFile(input)
  await page.waitForSelector('#download:not([disabled])', { timeout: 20000 })
  const reportText = await page.$eval('#report', (node) => node.innerText)
  for (const phrase of expectText) {
    if (!reportText.includes(phrase)) {
      throw new Error(`missing “${phrase}”\n${reportText}`)
    }
  }
  if (reportText.includes('Checked.') || reportText.includes('Not safe')) {
    throw new Error(`report is not one line per finding\n${reportText}`)
  }
  await page.waitForFunction(() => {
    const image = document.querySelector('#preview img')
    return image && image.complete && image.naturalWidth > 0
  })
  let selected = ''
  if (pixel?.select) {
    await page.waitForFunction((phrase) => {
      const node = document.querySelector('#page-text')
      return node && node.textContent.includes(phrase)
    }, {}, pixel.select)
    await page.evaluate(() => {
      document.querySelector('#page-text')?.scrollIntoView({ block: 'center' })
    })
    await page.evaluate(() => {
      const node = document.querySelector('#page-text')
      const range = document.createRange()
      range.selectNodeContents(node)
      const selection = window.getSelection()
      selection.removeAllRanges()
      selection.addRange(range)
    })
    selected = await page.evaluate(() => window.getSelection().toString())
    if (!selected.includes(pixel.select)) {
      throw new Error(`selection was “${selected}”`)
    }
  } else if (pixel) {
    const pixelValue = await samplePixel(page, pixel.x, pixel.y)
    assertRed(pixelValue, fileName)
  }
  if (slow) {
    await page.evaluate(() => window.scrollTo({ top: 0, behavior: 'instant' }))
    await delay(900)
    await page.evaluate(() => {
      document.querySelector('#page-text, #preview')?.scrollIntoView({ behavior: 'instant', block: 'center' })
    })
    await delay(1200)
  }
  const prefix = process.env.SHOT_PREFIX || ''
  if (pixel?.select) await shot(page, `${prefix}${fileName}-selected.png`)
  await shot(page, `${prefix}${fileName}-report.png`)
  await page.click('#download')
  await page.waitForSelector('#saved:not([hidden])')
  if (slow) await delay(1400)
  await shot(page, `${process.env.SHOT_PREFIX || ''}${fileName}-checked.png`)
  const savedPath = await waitForDownload(downloadDir, started)
  const savedBytes = new Uint8Array(await readFile(savedPath))
  const sourceBytes = new Uint8Array(await readFile(input))
  await verify(savedBytes, sourceBytes, savedPath)
  return { reportText, checkText, savedPath, selected }
}

const browser = await puppeteer.launch({
  executablePath: '/usr/bin/google-chrome',
  headless,
  defaultViewport: { width: 1440, height: 900 },
  args: [
    '--no-sandbox',
    '--disable-dev-shm-usage',
    '--window-size=1480,980',
    '--window-position=0,0',
    headless ? '' : '--start-fullscreen',
  ].filter(Boolean),
})

await rm(downloadDir, { recursive: true, force: true })
await mkdir(downloadDir, { recursive: true })
const page = await browser.newPage()
const client = await page.createCDPSession()
await client.send('Page.setDownloadBehavior', {
  behavior: 'allow',
  downloadPath: downloadDir,
})
page.on('pageerror', (error) => {
  console.error('PAGEERROR', error)
})
page.on('console', (message) => {
  if (message.type() === 'error') console.error('CONSOLE', message.text())
})

await page.goto(base, { waitUntil: 'networkidle0' })
await shot(page, `${process.env.SHOT_PREFIX || ''}idle.png`)
if (slow) await delay(1200)

const root = path.resolve('public/fixtures')
const pdfResult = await runCase(page, {
  input: path.join(root, 'quarterly-note.pdf'),
  fileName: 'pdf',
  expectText: [
    'Found open script:',
    'Found author: Fixture Author',
  ],
  pixel: { select: 'Keep this sentence' },
  verify: async (outBytes, sourceBytes) => {
    const verdict = verifyPdf(outBytes, inspectPdf(sourceBytes), sourceBytes)
    if (!verdict.ok) {
      throw new Error(verdict.checks.filter((item) => !item.pass).map((item) => item.label).join('; '))
    }
    const text = Buffer.from(outBytes).toString('latin1')
    if (text.includes('/JavaScript') || text.includes('/OpenAction')) {
      throw new Error('cleaned PDF still has active names in clear text')
    }
  },
})

const prefix = process.env.SHOT_PREFIX || ''
await page.click('#science > summary')
await page.waitForFunction(() => document.querySelector('#science')?.open)
await page.evaluate(() => document.querySelector('#science')?.scrollIntoView({ block: 'start' }))
if (slow) await delay(1000)
await shot(page, `${prefix}banner.png`)

await writeFile('/tmp/vibrant-plain.txt', 'hello\n')
const startedRefuse = Date.now()
await page.$('#file').then((input) => input.uploadFile('/tmp/vibrant-plain.txt'))
await page.waitForFunction(() => {
  const text = document.querySelector('#report')?.innerText || ''
  return text.includes('no download') || text.includes('not a type')
})
if (slow) await delay(800)
await shot(page, `${prefix}refused.png`)
void startedRefuse

let jpegResult = null
if (process.env.ONLY !== 'pdf') {
await page.reload({ waitUntil: 'networkidle0' })
if (slow) await delay(500)

jpegResult = await runCase(page, {
  input: path.join(root, 'noted-photo.jpg'),
  fileName: 'jpeg',
  expectText: [
    'Camera details',
    'A saved location',
    'Fixture comment',
    'FIXTURE-TRAILING-NOT-IMAGE',
    'No camera-details block',
    'No bytes after the end of the picture',
  ],
  pixel: { x: 80, y: 80 },
  verify: async (outBytes, sourceBytes, savedPath) => {
    const source = inspectJpeg(sourceBytes)
    const verdict = verifyJpeg(outBytes, source)
    if (!verdict.ok) {
      throw new Error(verdict.checks.filter((item) => !item.pass).map((item) => item.label).join('; '))
    }
    const info = await stat(savedPath)
    if (info.size < 500) throw new Error('cleaned jpeg is implausibly small')
  },
})

}
console.log(JSON.stringify({
  pdf: { saved: pdfResult.savedPath, selected: pdfResult.selected || true },
  jpeg: jpegResult && { saved: jpegResult.savedPath },
}, null, 2))
await browser.close()
