export interface SshMonitorRequest {
  sessionId: string
  hostId: string
  connectionId: string
  /** Unique for each visible, unpaused run. A late close cannot stop another run. */
  monitorId: string
}

/** All sizes are bytes. Unsupported or unreadable measurements stay null. */
export interface SshGpu {
  id: string
  name: string
  util: number | null
  used: number | null
  total: number | null
}

export interface SshProcess {
  pid: number
  name: string
  /** One fully occupied logical CPU = 100%. */
  cpu: number | null
  rss: number | null
  vram: number | null
}

export interface SshMonitorSample {
  cpu: number | null
  cores: number
  memoryTotal: number
  memoryUsed: number
  gpus: SshGpu[]
  nvidiaError: boolean
  processCount: number
  /** Union of the top 20 for each sortable metric. */
  processes: SshProcess[]
}

export type SshMonitorResult = { sample: SshMonitorSample } | { error: string }
