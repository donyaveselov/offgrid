export interface CatalogEntry {
  /** Name of the model constant exported by @qvac/sdk. */
  id: string
  name: string
  maker: string
  summary: string
  params: string
  reasoning: boolean
}

export const CATALOG: CatalogEntry[] = [
  {
    id: 'QWEN3_600M_INST_Q4', name: 'Qwen3 0.6B', maker: 'Alibaba', params: '0.6B', reasoning: true,
    summary: 'Smallest download. Quick answers and short rewrites on any machine.'
  },
  {
    id: 'LLAMA_3_2_1B_INST_Q4_0', name: 'Llama 3.2 1B', maker: 'Meta', params: '1B', reasoning: false,
    summary: 'Light and direct. Good for summaries and everyday questions.'
  },
  {
    id: 'QWEN3_1_7B_INST_Q4', name: 'Qwen3 1.7B', maker: 'Alibaba', params: '1.7B', reasoning: true,
    summary: 'A good balance for laptops with 8 GB of memory.'
  },
  {
    id: 'QWEN3_4B_INST_Q4_K_M', name: 'Qwen3 4B', maker: 'Alibaba', params: '4B', reasoning: true,
    summary: 'Noticeably better writing and code. Comfortable with 16 GB.'
  },
  {
    id: 'QWEN3_8B_INST_Q4_K_M', name: 'Qwen3 8B', maker: 'Alibaba', params: '8B', reasoning: true,
    summary: 'The strongest answers here. Wants a fast GPU and spare memory.'
  }
]
