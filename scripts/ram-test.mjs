import { createServer } from 'node:http'
import { execSync } from 'node:child_process'
import { mkdirSync, writeFileSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { pathToFileURL } from 'node:url'

process.env.BROWSERMIND_ALLOW_LOCALHOST = '1'
const distBrowser = path.resolve(process.cwd(), 'dist', 'server', 'services', 'browser.js')
const { BrowserService } = await import(pathToFileURL(distBrowser).href)

const DURATION_MS = Number(process.env.RAM_TEST_DURATION_MS || 120000)
const SAMPLE_MS = 5000
const LIMIT_BYTES = 3 * 1024 * 1024 * 1024
const ROUTE_COUNT = 50
const RUN_COUNT = Number(process.env.RAM_TEST_RUNS || 3)

const server = createServer((req, res) => {
  const index = Number((req.url || '').split('/')[2] || 0)
  const safeIndex = Number.isFinite(index) ? Math.max(0, Math.min(ROUTE_COUNT - 1, index)) : 0
  res.setHeader('Content-Type', 'text/html')
  res.end(`<html><head><title>Route ${safeIndex}</title></head><body>Route ${safeIndex}</body></html>`)
})

await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve))
const port = server.address().port
const baseUrl = `http://127.0.0.1:${port}`

function sampleChromiumRss() {
  try {
    if (process.platform === 'win32') {
      const output = execSync(
        'powershell -NoProfile -Command "Get-Process chrome,chromium -ErrorAction SilentlyContinue | Measure-Object -Property WorkingSet64 -Sum | Select-Object -ExpandProperty Sum"',
        { encoding: 'utf8', timeout: 4000 }
      )
      const value = Number(output.trim())
      return Number.isFinite(value) ? value : 0
    }
    const output = execSync(
      "ps -A -o rss=,comm= | awk '/chrome|chromium/ {sum += $1} END {print sum * 1024}'",
      { encoding: 'utf8', timeout: 4000 }
    )
    const value = Number(output.trim())
    return Number.isFinite(value) ? value : 0
  } catch {
    return 0
  }
}

function sampleMemory() {
  return process.memoryUsage().rss + sampleChromiumRss()
}

const runs = []
let totalIterations = 0

for (let runIndex = 0; runIndex < RUN_COUNT; runIndex += 1) {
  const service = new BrowserService()
  const startedAt = Date.now()
  const baselineRssBytes = sampleMemory()
  let peakRss = baselineRssBytes
  const samples = []
  let iterations = 0

  try {
    const page = await service.newPage()
    await page.goto(`${baseUrl}/route/0`, { timeout: 30000, waitUntil: 'domcontentloaded' })
    if ((await page.title()) !== 'Route 0') {
      throw new Error('unexpected fixture title')
    }

    const sampler = setInterval(() => {
      const rss = sampleMemory()
      samples.push({ timestamp: Date.now() - startedAt, rss })
      if (rss > peakRss) {
        peakRss = rss
      }
    }, SAMPLE_MS)

    try {
      while (Date.now() - startedAt < DURATION_MS) {
        for (let i = 0; i < ROUTE_COUNT && Date.now() - startedAt < DURATION_MS; i += 1) {
          await page.goto(`${baseUrl}/route/${i}`, { timeout: 30000, waitUntil: 'domcontentloaded' })
          await page.title()
          iterations += 1
          totalIterations += 1
        }
      }
    } finally {
      clearInterval(sampler)
    }

    const finalRss = sampleMemory()
    samples.push({ timestamp: Date.now() - startedAt, rss: finalRss })
    if (finalRss > peakRss) {
      peakRss = finalRss
    }

    await page.close()
  } finally {
    await service.close()
  }

  const runResult = {
    protocol: 'NFR-014',
    run: runIndex + 1,
    durationMs: Date.now() - startedAt,
    routeCount: ROUTE_COUNT,
    baselineRssBytes,
    peakRssBytes: peakRss,
    peakRssMb: Number((peakRss / (1024 * 1024)).toFixed(2)),
    sampleCount: samples.length,
    samplingIntervalMs: SAMPLE_MS,
    iterations,
    limitBytes: LIMIT_BYTES,
    outcome: peakRss < LIMIT_BYTES ? 'pass' : 'fail',
    samples,
    environment: {
      platform: process.platform,
      nodeVersion: process.version,
      totalMemoryBytes: os.totalmem(),
      hardware: 'current machine (not necessarily 4 GB)'
    }
  }

  mkdirSync(path.resolve(process.cwd(), 'data'), { recursive: true })
  writeFileSync(
    path.resolve(process.cwd(), 'data', `ram-test-run-${runIndex + 1}.json`),
    JSON.stringify(runResult, null, 2)
  )

  runs.push(runResult)
}

server.close()

const peakAcrossRuns = Math.max(...runs.map((run) => run.peakRssBytes))

const result = {
  protocol: 'NFR-014',
  durationMs: DURATION_MS,
  routeCount: ROUTE_COUNT,
  runCount: RUN_COUNT,
  totalIterations,
  baselineRssBytes: runs[0].baselineRssBytes,
  peakRssBytes: peakAcrossRuns,
  peakRssMb: Number((peakAcrossRuns / (1024 * 1024)).toFixed(2)),
  limitBytes: LIMIT_BYTES,
  outcome: peakAcrossRuns < LIMIT_BYTES ? 'pass' : 'fail',
  runs: runs.map(({ samples, ...rest }) => rest),
  samples: runs[runs.length - 1].samples,
  environment: {
    platform: process.platform,
    nodeVersion: process.version,
    totalMemoryBytes: os.totalmem(),
    hardware: 'current machine (not necessarily 4 GB)'
  }
}

mkdirSync(path.resolve(process.cwd(), 'data'), { recursive: true })
writeFileSync(path.resolve(process.cwd(), 'data', 'ram-test-result.json'), JSON.stringify(result, null, 2))
console.log(JSON.stringify({ peakRssMb: result.peakRssMb, durationMs: result.durationMs, runCount: result.runCount, outcome: result.outcome }, null, 2))