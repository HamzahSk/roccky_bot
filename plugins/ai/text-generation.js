import { askAiGateway, AiGatewayError, AI_GATEWAY_INVALID_CONFIG, AI_GATEWAY_NOT_CONFIGURED } from '../../lib/ai-gateway.js'
import { reportError } from '../../lib/runtime.js'

// Text AI commands run on the operator-configured AI gateway
// (lib/ai-gateway.js, `global.aiGateway`); every alias uses the configured
// model. Unlike passive agent mode, an explicit command always gets an
// honest reply when the gateway is not configured yet.
export default {
   command: ['ai', 'claude', 'copilot', 'deepsearch', 'deepseek', 'dgaf', 'dolphin', 'dreamanalyze', 'gita', 'glm', 'hammer', 'nexray', 'perplexity'],
   category: 'ai',
   async run(m, {
      isPrefix,
      command,
      text,
      setting
   }) {
      if (!text)
         return m.reply(`👉🏻 *Example*: ${isPrefix + command} hello`)
      await m.react('🕒')
      try {
         const instruction = typeof setting?.agentInstruction === 'string' ? setting.agentInstruction.trim().slice(0, 2000) : ''
         const answer = await askAiGateway([
            ...(instruction ? [{ role: 'system', content: instruction }] : []),
            { role: 'user', content: text.slice(0, 4000) }
         ])
         return m.reply(answer)
      } catch (error) {
         reportError('ai text', error)
         if (error instanceof AiGatewayError && error.code === AI_GATEWAY_NOT_CONFIGURED)
            return m.reply('❌ AI belum dikonfigurasi oleh owner (global.aiGateway).')
         if (error instanceof AiGatewayError && error.code === AI_GATEWAY_INVALID_CONFIG)
            return m.reply('❌ Konfigurasi AI gateway tidak valid. Hubungi owner.')
         return m.reply('❌ AI gateway gagal merespons. Coba lagi nanti.')
      }
   },
   limit: 1
}
