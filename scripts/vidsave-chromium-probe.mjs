import { chromium } from 'playwright'

const videoUrl = process.env.YOUTUBE_URL || 'https://youtu.be/tt9U3MjpTm0'
const siteUrl = 'https://mm.vidssave.com/youtube-video'
const browser = await chromium.launch({ headless: true })
const page = await browser.newPage({ locale: 'en-US' })
const observedResources = []
const observedRequests = []
const failedRequests = []
const consoleErrors = []

const summarizePayload = (value, found = []) => {
   if (!value || typeof value !== 'object') return found
   if (Array.isArray(value)) {
      for (const item of value) summarizePayload(item, found)
      return found
   }
   if (value.quality || value.format || value.resource_content) {
      found.push({
         quality: value.quality || null,
         format: value.format || null,
         type: value.type || null,
         hasResource: Boolean(value.resource_content)
      })
   }
   for (const item of Object.values(value)) summarizePayload(item, found)
   return found
}

page.on('request', request => {
   try {
      const url = new URL(request.url())
      const isApiRequest = ['xhr', 'fetch', 'document'].includes(request.resourceType()) || request.method() !== 'GET'
      if (isApiRequest && !url.pathname.includes('pushlog_sdk'))
         observedRequests.push(`${request.method()} ${url.hostname}${url.pathname}`)
   } catch { /* Ignore non-URL requests. */ }
})

page.on('requestfailed', request => {
   try {
      const url = new URL(request.url())
      if (request.resourceType() === 'xhr' || request.resourceType() === 'fetch' || request.method() !== 'GET')
         failedRequests.push(`${request.method()} ${url.hostname}${url.pathname}: ${request.failure()?.errorText || 'failed'}`)
   } catch { /* Ignore non-URL requests. */ }
})
page.on('console', message => {
   if (message.type() === 'error') consoleErrors.push(message.text().slice(0, 250))
})

page.on('response', async response => {
   try {
      const url = new URL(response.url())
      const contentType = response.headers()['content-type'] || ''
      if (!contentType.includes('json')) return
      const payload = await response.json()
      const resources = summarizePayload(payload)
      if (resources.length) observedResources.push(...resources)
      console.log(`VidSave JSON ${response.status()} ${url.hostname}${url.pathname}: ${JSON.stringify({
         keys: Object.keys(payload || {}),
         dataKeys: Object.keys(payload?.data || {}),
         resourceOptions: resources
      })}`)
   } catch (error) {
      console.log(`Could not summarize a VidSave JSON response: ${error.message}`)
   }
})

try {
   const response = await page.goto(siteUrl, { waitUntil: 'domcontentloaded', timeout: 45000 })
   if (!response?.ok()) throw new Error(`VidSave homepage returned HTTP ${response?.status() ?? 'no response'}`)
   await page.waitForTimeout(2500)

   const inputSelector = 'input:not([type="hidden"]), textarea'
   const controls = await page.locator(inputSelector).evaluateAll(inputs => inputs.map(input => ({
      type: input.type || 'textarea',
      placeholder: input.placeholder,
      name: input.name,
      aria: input.getAttribute('aria-label'),
      disabled: input.disabled,
      visible: Boolean(input.offsetWidth || input.offsetHeight || input.getClientRects().length)
   })))
   const buttons = await page.locator('button, input[type="submit"]').evaluateAll(items => items.map(button => ({
      text: (button.innerText || button.value || '').trim().slice(0, 100),
      aria: button.getAttribute('aria-label'),
      type: button.type,
      disabled: button.disabled,
      visible: Boolean(button.offsetWidth || button.offsetHeight || button.getClientRects().length)
   })))
   const forms = await page.locator('form').evaluateAll(items => items.map(form => ({
      action: form.action,
      method: form.method,
      inputs: [...form.querySelectorAll('input:not([type="hidden"]),textarea')].length
   })))
   console.log(`Page: ${JSON.stringify({ title: await page.title(), url: page.url(), controls, buttons, forms })}`)
   const initialText = (await page.locator('body').innerText()).replace(/\s+/g, ' ').trim()

   const inputIndex = controls.findIndex(input => input.visible && /url|link|video|youtube/i.test(`${input.type} ${input.placeholder} ${input.name} ${input.aria}`))
   const fallbackIndex = controls.findIndex(input => input.visible && ['text', 'url', 'search'].includes(input.type))
   const selectedInput = inputIndex >= 0 ? inputIndex : fallbackIndex
   if (selectedInput < 0) throw new Error('VidSave page did not expose a visible URL input.')

   const inputs = page.locator(inputSelector)
   await inputs.nth(selectedInput).fill(videoUrl)
   const form = inputs.nth(selectedInput).locator('xpath=ancestor::form[1]')
   const formButtons = form.locator('button:visible, input[type="submit"]:visible')
   if (await form.count() && await formButtons.count()) {
      await formButtons.first().click({ timeout: 10000 })
   } else if (await form.count()) {
      await form.evaluate(element => element.requestSubmit())
   } else {
      const buttonIndex = buttons.findIndex(button => button.visible && /download|start|convert|fetch|get/i.test(`${button.text} ${button.aria}`))
      if (buttonIndex >= 0)
         await page.locator('button, input[type="submit"]').nth(buttonIndex).click({ timeout: 10000 })
      else
         await inputs.nth(selectedInput).press('Enter')
   }

   await page.waitForTimeout(2500)
   if (!observedResources.length && !observedRequests.some(path => /parse|download|media|video|youtube/i.test(path)))
      await inputs.nth(selectedInput).press('Enter').catch(() => {})
   await page.waitForTimeout(10000)
   const bodyText = (await page.locator('body').innerText()).replace(/\s+/g, ' ').trim()
   const anchors = await page.locator('a[href]').evaluateAll(items => items.map(anchor => {
      try {
         const link = new URL(anchor.href)
         return { text: (anchor.innerText || '').trim().slice(0, 80), host: link.hostname, path: link.pathname }
      } catch { return null }
   }).filter(Boolean).slice(0, 30))
   const resultActions = await page.locator('a[href],button,input[type="submit"]').evaluateAll(items => items.flatMap(element => {
      const text = (element.innerText || element.value || '').replace(/\s+/g, ' ').trim().slice(0, 120)
      const parentText = (element.parentElement?.innerText || '').replace(/\s+/g, ' ').trim().slice(0, 220)
      if (!/download|mp4|mp3|\d{3,4}p|kbps/i.test(`${text} ${parentText}`)) return []
      let link = null
      try {
         if (element.href) {
            const url = new URL(element.href)
            link = { host: url.hostname, path: url.pathname, queryKeys: [...url.searchParams.keys()] }
         }
      } catch { /* Element has no URL. */ }
      return [{ tag: element.tagName, text, parentText, link, data: { ...element.dataset } }]
   }).slice(0, 30))
   const findQualityLabels = text => [...new Set(
      [...text.matchAll(/\b(?:\d{3,4}\s*p|\d{2,4}\s*kbps)\b/gi)].map(match => match[0].replace(/\s+/g, '').toUpperCase())
   )]
   const initialQualities = new Set(findQualityLabels(initialText))
   const newQualityOptions = findQualityLabels(bodyText).filter(label => !initialQualities.has(label))
   const summary = {
      title: await page.title(),
      url: page.url(),
      controls,
      buttons,
      forms,
      text: bodyText.slice(0, 700),
      anchors: anchors.slice(0, 5),
      resultActions,
      requests: observedRequests.slice(0, 20),
      resourceOptions: observedResources,
      newQualityOptions,
      failedRequests: failedRequests.slice(0, 20),
      consoleErrors: consoleErrors.slice(0, 20)
   }
   console.log(`Result page: ${JSON.stringify(summary)}`)
   const annotation = JSON.stringify(summary).slice(0, 4000)
      .replaceAll('%', '%25').replaceAll('\r', '%0D').replaceAll('\n', '%0A')
   console.log(`::notice title=VidSave Chromium diagnostics::${annotation}`)

   if (!observedResources.length && !newQualityOptions.length)
      throw new Error('Chromium loaded VidSave but did not observe any downloadable quality options. Check the action logs for page/API diagnostics; bot protection or IP blocking may be active.')
   console.log('VidSave Chromium probe found quality options.')
} catch (error) {
   const detail = `${error?.name || 'Error'}: ${error?.message || String(error)}`.slice(0, 1000)
   console.error(detail)
   const annotation = detail.replaceAll('%', '%25').replaceAll('\r', '%0D').replaceAll('\n', '%0A')
   console.error(`::error title=VidSave Chromium probe::${annotation}`)
   process.exitCode = 1
} finally {
   await page.screenshot({ path: 'vidsave-chromium-probe.png', fullPage: true }).catch(() => {})
   await browser.close()
}
