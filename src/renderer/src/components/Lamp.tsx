import type { EngineStatus } from '@shared/types'

/** Lit while a model is in memory. */
export function Lamp({ phase }: { phase: EngineStatus['phase'] }) {
  return <span className="lamp" data-phase={phase} aria-hidden="true" />
}
