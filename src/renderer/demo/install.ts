// Runs before the app's entry is evaluated: the app reads window.offgrid as it starts.
import { createDemoBridge } from './bridge'
import { showNotice } from './notice'

window.offgrid = createDemoBridge(showNotice)
