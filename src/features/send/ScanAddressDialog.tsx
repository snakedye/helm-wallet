import { useEffect, useRef, useState } from 'react'
import { useDialogFocus } from '../../app/useDialogFocus'
import { assertScannedAddress } from './scanAddress'
import { SendDialog } from './SendDialog'

type ScanState = 'starting' | 'scanning' | 'error'
interface DetectedBarcode {
  rawValue: string
}
interface BarcodeDetectorLike {
  detect(source: CanvasImageSource): Promise<DetectedBarcode[]>
}
interface BarcodeDetectorConstructor {
  new (options?: { formats?: string[] }): BarcodeDetectorLike
  getSupportedFormats?: () => Promise<string[]>
}
const QR_MISMATCH =
  'That QR code does not contain a 64-character address or a 128-character data-tagged address. Enter the address manually.'
function cameraErrorMessage(error: unknown): string {
  const name = (error as { name?: string } | null)?.name
  if (name === 'NotAllowedError' || name === 'SecurityError')
    return 'Camera access was denied. Enter the address manually instead.'
  if (name === 'NotFoundError' || name === 'OverconstrainedError')
    return 'No camera was found. Enter the address manually instead.'
  return 'The camera could not start. Enter the address manually instead.'
}

/**
 * User-initiated only. Every exit path stops the MediaStream: close, escape,
 * unmount, navigation, and a vault lock all tear the video tracks down.
 */
export function ScanAddressDialog({
  open,
  locked = false,
  onClose,
  onScanned,
}: {
  open: boolean
  locked?: boolean
  onClose: () => void
  onScanned: (address: string) => void
}) {
  const videoRef = useRef<HTMLVideoElement>(null)
  const canvasRef = useRef<HTMLCanvasElement>(null)
  const streamRef = useRef<MediaStream | null>(null)
  const timerRef = useRef<number | null>(null)
  const cancelledRef = useRef(false)
  const closeRef = useRef<HTMLButtonElement>(null)
  const panelRef = useDialogFocus(open && !locked, onClose, closeRef)
  const onCloseRef = useRef(onClose)
  const onScannedRef = useRef(onScanned)
  onCloseRef.current = onClose
  onScannedRef.current = onScanned
  const [state, setState] = useState<ScanState>('starting')
  const [message, setMessage] = useState<string | null>(null)

  useEffect(() => {
    if (!open) return
    if (locked) {
      onCloseRef.current()
      return
    }
    cancelledRef.current = false
    setState('starting')
    setMessage(null)
    function stop() {
      cancelledRef.current = true
      if (timerRef.current !== null) {
        window.clearInterval(timerRef.current)
        timerRef.current = null
      }
      const stream = streamRef.current
      streamRef.current = null
      stream?.getTracks().forEach((track) => track.stop())
      if (videoRef.current !== null) videoRef.current.srcObject = null
    }
    const fail = (text: string, halt = false) => {
      if (halt) stop()
      setMessage(text)
      setState('error')
    }
    async function beginDetection() {
      const Ctor = (
        globalThis as unknown as {
          BarcodeDetector?: BarcodeDetectorConstructor
        }
      ).BarcodeDetector
      let detector: BarcodeDetectorLike | null = null
      if (Ctor !== undefined) {
        try {
          const formats = Ctor.getSupportedFormats
            ? await Ctor.getSupportedFormats()
            : ['qr_code']
          if (formats.includes('qr_code'))
            detector = new Ctor({ formats: ['qr_code'] })
        } catch {
          detector = null
        }
      }
      let decodeFallback: ((image: ImageData) => string | null) | null = null
      if (detector === null) {
        try {
          const jsQR = (await import('jsqr')).default
          decodeFallback = (image) =>
            jsQR(image.data, image.width, image.height)?.data ?? null
        } catch {
          fail(
            'This browser cannot read QR codes. Enter the address manually instead.',
            true,
          )
          return
        }
      }
      const scan = async () => {
        if (cancelledRef.current) return
        const video = videoRef.current
        const canvas = canvasRef.current
        if (video === null || canvas === null || video.videoWidth === 0) return
        let raw: string | null = null
        try {
          if (detector !== null)
            raw = (await detector.detect(video))[0]?.rawValue ?? null
          else if (decodeFallback !== null) {
            const width = Math.min(video.videoWidth, 640)
            const height = Math.round(
              (video.videoHeight / video.videoWidth) * width,
            )
            canvas.width = width
            canvas.height = height
            const context = canvas.getContext('2d', {
              willReadFrequently: true,
            })
            if (context === null) return
            context.drawImage(video, 0, 0, width, height)
            raw = decodeFallback(context.getImageData(0, 0, width, height))
          }
        } catch {
          return
        }
        if (raw === null || cancelledRef.current) return
        try {
          const address = assertScannedAddress(raw)
          stop()
          onScannedRef.current(address)
          onCloseRef.current()
        } catch {
          fail(QR_MISMATCH, true)
        }
      }
      timerRef.current = window.setInterval(() => void scan(), 240)
    }
    async function start() {
      try {
        const stream = await navigator.mediaDevices.getUserMedia({
          video: { facingMode: { ideal: 'environment' } },
          audio: false,
        })
        if (cancelledRef.current) {
          stream.getTracks().forEach((track) => track.stop())
          return
        }
        streamRef.current = stream
        if (videoRef.current !== null) {
          videoRef.current.srcObject = stream
          await videoRef.current.play().catch(() => undefined)
        }
        setState('scanning')
        await beginDetection()
      } catch (error) {
        if (!cancelledRef.current) fail(cameraErrorMessage(error))
      }
    }
    void start()
    return stop
  }, [locked, open])

  if (!open) return null
  return (
    <SendDialog
      onClose={onClose}
      labelledBy="scan-address-title"
      descriptionId="scan-address-help"
      title="Scan an address"
      titleClass="text-[17px] font-semibold tracking-[-0.01em]"
      description="Point the camera at a Helm address QR code."
      panelClass="max-w-sm"
      dimClass="bg-ink/45"
      closeLabel="Close scanner"
      panelRef={panelRef}
      closeRef={closeRef}
    >
      <div className="mt-4 overflow-hidden rounded-[12px] border border-line bg-ink/90">
        <video
          ref={videoRef}
          muted
          playsInline
          aria-label="Camera preview"
          className="aspect-square max-h-[45dvh] w-full object-cover short:max-h-[38dvh]"
        />
        <canvas ref={canvasRef} className="hidden" aria-hidden="true" />
      </div>
      <p
        role={state === 'error' ? 'alert' : 'status'}
        className={
          state === 'error'
            ? 'mt-3 text-[13px] leading-5 text-warning'
            : 'mt-3 text-[13px] leading-5 text-muted'
        }
      >
        {state === 'error'
          ? message
          : state === 'starting'
            ? 'Starting the camera…'
            : 'Looking for a code…'}
      </p>
      <div className="mt-4 flex flex-wrap gap-2">
        <button
          type="button"
          onClick={onClose}
          className="inline-flex min-h-11 items-center rounded-[10px] border border-control-line px-3.5 text-[13px] font-medium text-ink hover:bg-surface-muted"
        >
          Enter address manually
        </button>
      </div>
    </SendDialog>
  )
}
