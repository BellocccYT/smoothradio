import type { Station } from './types'
import { isHlsUrl, clamp } from './utils'

interface Handlers {
  onPlaying?: () => void
  onWaiting?: () => void
  onPause?: () => void
  onError?: (message: string) => void
}

interface SpectrumGraph {
  context: AudioContext
  analyser: AnalyserNode
  data: Uint8Array<ArrayBuffer>
}

class AudioEngine {
  /**
   * Zwei Elemente: `plain` spielt Streams ohne CORS. Sobald ein Stream CORS
   * erlaubt, läuft er über `analysed`, dessen Ausgang im Web-Audio-Graph hängt
   * und damit echte Spektrumdaten für den Visualizer liefert.
   */
  private readonly plain = new Audio()
  private analysed: HTMLAudioElement | null = null
  private active: HTMLAudioElement = this.plain
  private context: AudioContext | null = null
  private graph: SpectrumGraph | null = null
  private readonly corsOrigins = new Map<string, boolean>()
  private hls: { destroy: () => void } | null = null
  private loadToken = 0
  private handlers: Handlers = {}
  private volume = 0.8
  private fadeFrame: number | null = null

  constructor() {
    this.plain.preload = 'none'
    this.plain.volume = this.volume
    this.wire(this.plain)
  }

  setHandlers(handlers: Handlers): void {
    this.handlers = handlers
  }

  async play(station: Station): Promise<void> {
    const token = ++this.loadToken
    const wantsHls = Boolean(station.hls) || isHlsUrl(station.url)

    // AudioContext noch im Klick-Kontext anlegen, damit der Browser ihn freigibt.
    this.ensureContext()
    this.destroyHls()
    this.cancelFade()
    this.resetElement(this.plain)
    this.resetElement(this.analysed)

    const analyzable = wantsHls || (await this.supportsCors(station.url))
    if (token !== this.loadToken) return

    const element = analyzable ? this.ensureAnalysed() : this.plain
    this.active = element
    element.volume = 0

    if (wantsHls) {
      try {
        const { default: Hls } = await import('hls.js')
        if (token !== this.loadToken) return
        if (Hls.isSupported()) {
          const instance = new Hls({
            enableWorker: true,
            lowLatencyMode: false,
            backBufferLength: 30
          })
          this.hls = instance
          instance.on(Hls.Events.ERROR, (_event, data) => {
            if (!data.fatal) return
            if (data.type === Hls.ErrorTypes.NETWORK_ERROR) instance.startLoad()
            else this.handlers.onError?.('Der HLS-Stream konnte nicht geladen werden.')
          })
          instance.on(Hls.Events.MANIFEST_PARSED, () => {
            void element.play().catch((error) => this.handlePlayError(error, token))
          })
          instance.loadSource(station.url)
          instance.attachMedia(element)
          return
        }
        element.src = station.url
      } catch {
        element.src = station.url
      }
    } else {
      element.src = station.url
    }

    element.load()
    try {
      await element.play()
    } catch (error) {
      this.handlePlayError(error, token)
    }
  }

  async resume(): Promise<void> {
    if (!this.active.currentSrc) return
    this.active.volume = 0
    void this.graph?.context.resume().catch(() => undefined)
    try {
      await this.active.play()
    } catch (error) {
      if ((error as DOMException)?.name !== 'AbortError') {
        this.handlers.onError?.('Wiedergabe konnte nicht gestartet werden.')
      }
    }
  }

  pause(): void {
    this.cancelFade()
    this.active.pause()
  }

  stop(): void {
    this.loadToken++
    this.cancelFade()
    this.destroyHls()
    this.resetElement(this.plain)
    this.resetElement(this.analysed)
  }

  setVolume(value: number): void {
    this.volume = clamp(value, 0, 1)
    if (this.fadeFrame === null) this.active.volume = this.volume
  }

  /**
   * Aktuelle Frequenzdaten (0–255 pro Bin) für den Visualizer, oder `null`,
   * wenn für den laufenden Stream keine Analyse möglich ist (kein CORS).
   */
  readSpectrum(): Uint8Array | null {
    const graph = this.graph
    if (!graph || this.active !== this.analysed || this.active.paused) return null
    graph.analyser.getByteFrequencyData(graph.data)
    return graph.data
  }

  get currentTime(): number {
    return this.active.currentTime
  }

  get hasSource(): boolean {
    return Boolean(this.active.currentSrc) || Boolean(this.hls)
  }

  private wire(element: HTMLAudioElement): void {
    element.preload = 'none'
    element.addEventListener('playing', () => {
      if (element !== this.active) return
      this.handlers.onPlaying?.()
      if (this.graph) void this.graph.context.resume().catch(() => undefined)
      this.fadeTo(this.volume, 700)
    })
    element.addEventListener('waiting', () => {
      if (element === this.active) this.handlers.onWaiting?.()
    })
    element.addEventListener('stalled', () => {
      if (element === this.active) this.handlers.onWaiting?.()
    })
    element.addEventListener('pause', () => {
      if (element === this.active) this.handlers.onPause?.()
    })
    element.addEventListener('error', () => {
      if (element !== this.active || !element.currentSrc) return
      this.handlers.onError?.(this.describeError(element))
    })
  }

  private ensureContext(): void {
    if (this.context) return
    try {
      this.context = new AudioContext()
    } catch {
      this.context = null
    }
  }

  private ensureAnalysed(): HTMLAudioElement {
    if (!this.analysed) {
      const element = new Audio()
      // Muss vor dem ersten `src` gesetzt sein, sonst liefert Web Audio Stille.
      element.crossOrigin = 'anonymous'
      this.wire(element)
      this.analysed = element
    }
    this.ensureGraph()
    const context = this.context
    if (context?.state === 'suspended') void context.resume().catch(() => undefined)
    return this.analysed
  }

  private ensureGraph(): void {
    if (this.graph || !this.analysed || !this.context) return
    try {
      const source = this.context.createMediaElementSource(this.analysed)
      const analyser = this.context.createAnalyser()
      analyser.fftSize = 2048
      analyser.smoothingTimeConstant = 0.8
      source.connect(analyser)
      analyser.connect(this.context.destination)
      this.graph = {
        context: this.context,
        analyser,
        data: new Uint8Array(analyser.frequencyBinCount)
      }
    } catch {
      this.graph = null
    }
  }

  /**
   * Prüft einmal pro Origin, ob der Stream CORS erlaubt. Nur dann darf er über
   * ein analysierbares Element laufen – sonst würde Web Audio ihn stummschalten.
   */
  private async supportsCors(url: string): Promise<boolean> {
    let origin: string
    try {
      origin = new URL(url, window.location.href).origin
    } catch {
      return false
    }

    const cached = this.corsOrigins.get(origin)
    if (cached !== undefined) return cached

    try {
      if (window.localStorage.getItem(`funkkunst:cors:${origin}`) === '1') {
        this.corsOrigins.set(origin, true)
        return true
      }
    } catch {
      // localStorage kann blockiert sein – dann eben jedes Mal prüfen.
    }

    const controller = new AbortController()
    const timer = window.setTimeout(() => controller.abort(), 2500)
    let supported = false
    try {
      const response = await fetch(url, { mode: 'cors', cache: 'no-store', signal: controller.signal })
      supported = response.ok
      void response.body?.cancel().catch(() => undefined)
    } catch {
      supported = false
    } finally {
      window.clearTimeout(timer)
      controller.abort()
    }

    // Manche Sender (z. B. SomaFM) blocken GET ohne Range, erlauben aber HEAD.
    if (!supported) {
      const headController = new AbortController()
      const headTimer = window.setTimeout(() => headController.abort(), 2500)
      try {
        const response = await fetch(url, {
          method: 'HEAD',
          mode: 'cors',
          cache: 'no-store',
          signal: headController.signal
        })
        supported = response.ok
      } catch {
        supported = false
      } finally {
        window.clearTimeout(headTimer)
        headController.abort()
      }
    }

    this.corsOrigins.set(origin, supported)
    if (supported) {
      try {
        window.localStorage.setItem(`funkkunst:cors:${origin}`, '1')
      } catch {
        // ignorieren
      }
    }
    return supported
  }

  private resetElement(element: HTMLAudioElement | null): void {
    if (!element) return
    try {
      element.pause()
    } catch {
      // ignorieren
    }
    element.removeAttribute('src')
    element.load()
  }

  private fadeTo(target: number, duration: number): void {
    this.cancelFade()
    const start = this.active.volume
    const startAt = performance.now()
    const step = (now: number): void => {
      const progress = Math.min(1, (now - startAt) / duration)
      const eased = 1 - Math.pow(1 - progress, 3)
      this.active.volume = clamp(start + (target - start) * eased, 0, 1)
      if (progress < 1) this.fadeFrame = requestAnimationFrame(step)
      else this.fadeFrame = null
    }
    this.fadeFrame = requestAnimationFrame(step)
  }

  private cancelFade(): void {
    if (this.fadeFrame !== null) {
      cancelAnimationFrame(this.fadeFrame)
      this.fadeFrame = null
    }
  }

  private destroyHls(): void {
    if (this.hls) {
      try {
        this.hls.destroy()
      } catch {
        // ignore
      }
      this.hls = null
    }
  }

  private handlePlayError(error: unknown, token: number): void {
    if (token !== this.loadToken) return
    const name = (error as DOMException)?.name
    if (name === 'AbortError') return
    if (name === 'NotAllowedError') {
      this.handlers.onError?.('Wiedergabe wurde blockiert. Bitte erneut auf Play drücken.')
      return
    }
    this.handlers.onError?.(this.describeError(this.active))
  }

  private describeError(element: HTMLAudioElement): string {
    const error = element.error
    if (!error) return 'Der Stream konnte nicht geladen werden.'
    switch (error.code) {
      case MediaError.MEDIA_ERR_ABORTED:
        return 'Der Stream wurde abgebrochen.'
      case MediaError.MEDIA_ERR_NETWORK:
        return 'Netzwerkfehler: Der Stream ist gerade nicht erreichbar.'
      case MediaError.MEDIA_ERR_DECODE:
        return 'Der Stream konnte nicht dekodiert werden.'
      case MediaError.MEDIA_ERR_SRC_NOT_SUPPORTED:
        return 'Stream nicht erreichbar oder Format nicht unterstützt.'
      default:
        return 'Unbekannter Wiedergabefehler.'
    }
  }
}

export const audioEngine = new AudioEngine()
