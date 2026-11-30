// What the web preview starts with: the real catalog, one small model already on disk and in memory, and two chats
// copied from runs of that model, so every view has something real to show.
import type { Conversation, DiagnosticInfo, ModelFit, ModelView, Settings, SystemInfo } from '@shared/types'
import { DEFAULT_SETTINGS } from '@shared/types'
import { CATALOG } from '../../main/catalog'
import { version } from '../../../package.json'

export const READY_MODEL = 'QWEN3_600M_INST_Q4'

/** Download sizes and memory estimates as the desktop app reports them on a 16 GB Mac. */
const SIZES: Record<string, { size: number; memory: number }> = {
  QWEN3_600M_INST_Q4: { size: 382e6, memory: 1.4e9 },
  LLAMA_3_2_1B_INST_Q4_0: { size: 773e6, memory: 1.5e9 },
  QWEN3_1_7B_INST_Q4: { size: 1.1e9, memory: 2.2e9 },
  QWEN3_4B_INST_Q4_K_M: { size: 2.5e9, memory: 3.9e9 },
  QWEN3_8B_INST_Q4_K_M: { size: 5e9, memory: 6.1e9 }
}

export function models(): ModelView[] {
  return CATALOG.map((entry) => {
    const sizeBytes = SIZES[entry.id]?.size ?? 0
    const ready = entry.id === READY_MODEL
    return { ...entry, sizeBytes, state: ready ? 'ready' : 'absent', downloadedBytes: ready ? sizeBytes : 0 }
  })
}

export function fit(id: string): ModelFit {
  const memory = SIZES[id]?.memory
  return memory ? { verdict: 'fits', usedBytes: memory, freeBytes: 9.2e9 } : { verdict: 'unknown' }
}

export const settings = (): Settings => ({ ...DEFAULT_SETTINGS, lastModelId: READY_MODEL })

export function conversations(now = Date.now()): Conversation[] {
  const at = (minutesAgo: number) => now - minutesAgo * 60_000
  return [
    {
      id: 'demo-reverse',
      title: 'Write a short Python function that reverses a s…',
      createdAt: at(14),
      updatedAt: at(12),
      messages: [
        { id: 'r1', role: 'user', content: 'Write a short Python function that reverses a string. Use a code block.', createdAt: at(14) },
        {
          id: 'r2',
          role: 'assistant',
          modelId: READY_MODEL,
          createdAt: at(14),
          thinking: 'They want a short function and a code block. Slicing with a step of -1 is the usual way in Python, so one line is enough. I can show a call too.',
          content: [
            'Here is a short Python function that reverses a string:',
            '',
            '```python',
            'def reverse_string(s: str) -> str:',
            '    return s[::-1]',
            '',
            'print(reverse_string("offgrid"))  # dirgffo',
            '```',
            '',
            'The slice `s[::-1]` walks the whole string with a step of **-1**, so it reads the characters from the last to the first.'
          ].join('\n'),
          stats: { tokensPerSecond: 205, timeToFirstToken: 180, generatedTokens: 112, device: 'gpu' }
        },
        { id: 'r3', role: 'user', content: 'My favourite colour is teal. Reply with OK.', createdAt: at(12) },
        {
          id: 'r4', role: 'assistant', modelId: READY_MODEL, createdAt: at(12), content: 'OK.',
          stats: { tokensPerSecond: 189, timeToFirstToken: 90, generatedTokens: 3, device: 'gpu' }
        }
      ]
    },
    {
      id: 'demo-prime',
      title: 'Is 17 prime? Answer in one sentence.',
      createdAt: at(40),
      updatedAt: at(40),
      messages: [
        { id: 'p1', role: 'user', content: 'Is 17 prime? Answer in one sentence.', createdAt: at(40) },
        {
          id: 'p2',
          role: 'assistant',
          modelId: READY_MODEL,
          createdAt: at(40),
          thinking: 'Check divisors up to the square root of 17, which is a little over 4. 17 is odd, 1 + 7 = 8 is not a multiple of 3, and 4 is covered by 2. No divisors, so it is prime.',
          content: 'Yes, 17 is a prime number: it has no divisors other than 1 and itself.',
          stats: { tokensPerSecond: 212, timeToFirstToken: 140, generatedTokens: 86, device: 'gpu' }
        }
      ]
    }
  ]
}

export const systemInfo = (): SystemInfo => ({
  platform: 'darwin',
  arch: 'arm64',
  cpu: 'Apple M3 Pro',
  totalMemory: 18e9,
  freeMemory: 9.2e9,
  version,
  modelsPath: 'Not on disk: this is a web preview'
})

export const diagnosticInfo = (): DiagnosticInfo => ({
  os: 'macOS 15.5',
  arch: 'arm64',
  translated: false,
  cpu: 'Apple M3 Pro',
  cores: 11,
  totalMemory: 18e9,
  freeMemory: 9.2e9,
  freeDisk: 210e9,
  electron: '',
  chrome: '',
  packaged: false,
  dataFolder: 'Not on disk: this is a web preview',
  gpus: [{ name: 'Apple M3 Pro', vulkan: null }],
  gpuError: null
})
