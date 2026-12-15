import React, { useCallback, useEffect, useRef, useState } from "react";
import { Eraser, X, Check } from "lucide-react";

interface SignaturePadProps {
  open: boolean;
  doctorName: string;
  amount: number;
  paymentMode: 'upi' | 'cash' | 'bank_transfer';
  /** Text of the confirm button. Defaults to "Confirm". */
  confirmLabel?: string;
  onCancel: () => void;
  onConfirm: (signatureDataUrl: string, signedAt: string) => void; // PNG data URL, ISO timestamp
}

const PAYMENT_MODE_LABELS: Record<SignaturePadProps['paymentMode'], string> = {
  upi: 'UPI',
  cash: 'Cash',
  bank_transfer: 'Bank Transfer',
};

const CANVAS_HEIGHT = 200; // CSS px
const STROKE_WIDTH = 2.5; // CSS px
const STROKE_COLOR = '#1f2937';
const EXPORT_MAX_WIDTH = 600;

const formatDateTime = (d: Date) =>
  d.toLocaleString('en-IN', {
    day: 'numeric',
    month: 'short',
    year: 'numeric',
    hour: 'numeric',
    minute: '2-digit',
    second: '2-digit',
    hour12: true,
  });

const SignaturePad: React.FC<SignaturePadProps> = ({
  open,
  doctorName,
  amount,
  paymentMode,
  confirmLabel = 'Confirm',
  onCancel,
  onConfirm,
}) => {
  const containerRef = useRef<HTMLDivElement>(null);
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const drawingRef = useRef(false);
  const lastPointRef = useRef<{ x: number; y: number } | null>(null);
  const [hasDrawn, setHasDrawn] = useState(false);
  const [now, setNow] = useState(() => new Date());

  // Size the canvas backing store to container width * devicePixelRatio and clear it.
  const setupCanvas = useCallback(() => {
    const canvas = canvasRef.current;
    const container = containerRef.current;
    if (!canvas || !container) return;
    const dpr = window.devicePixelRatio || 1;
    const width = container.clientWidth;
    canvas.style.width = `${width}px`;
    canvas.style.height = `${CANVAS_HEIGHT}px`;
    canvas.width = Math.round(width * dpr);
    canvas.height = Math.round(CANVAS_HEIGHT * dpr);
    const ctx = canvas.getContext('2d');
    if (!ctx) return;
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    ctx.lineWidth = STROKE_WIDTH;
    ctx.lineCap = 'round';
    ctx.lineJoin = 'round';
    ctx.strokeStyle = STROKE_COLOR;
    ctx.fillStyle = STROKE_COLOR;
    drawingRef.current = false;
    lastPointRef.current = null;
    setHasDrawn(false);
  }, []);

  // Reset canvas each time the modal opens.
  useEffect(() => {
    if (!open) return;
    setNow(new Date());
    // Wait one frame so the container has laid out and has a width.
    const raf = requestAnimationFrame(setupCanvas);
    return () => cancelAnimationFrame(raf);
  }, [open, setupCanvas]);

  // Live clock while open.
  useEffect(() => {
    if (!open) return;
    const id = setInterval(() => setNow(new Date()), 1000);
    return () => clearInterval(id);
  }, [open]);

  // Prevent body scroll while open.
  useEffect(() => {
    if (!open) return;
    const prev = document.body.style.overflow;
    document.body.style.overflow = 'hidden';
    return () => {
      document.body.style.overflow = prev;
    };
  }, [open]);

  const getPoint = (e: React.PointerEvent<HTMLCanvasElement>) => {
    const rect = e.currentTarget.getBoundingClientRect();
    return { x: e.clientX - rect.left, y: e.clientY - rect.top };
  };

  const handlePointerDown = (e: React.PointerEvent<HTMLCanvasElement>) => {
    const ctx = e.currentTarget.getContext('2d');
    if (!ctx) return;
    e.preventDefault();
    e.currentTarget.setPointerCapture(e.pointerId);
    drawingRef.current = true;
    const p = getPoint(e);
    lastPointRef.current = p;
    // Draw a dot so a single tap still leaves a mark.
    ctx.beginPath();
    ctx.arc(p.x, p.y, STROKE_WIDTH / 2, 0, Math.PI * 2);
    ctx.fill();
    if (!hasDrawn) setHasDrawn(true);
  };

  const handlePointerMove = (e: React.PointerEvent<HTMLCanvasElement>) => {
    if (!drawingRef.current || !lastPointRef.current) return;
    const ctx = e.currentTarget.getContext('2d');
    if (!ctx) return;
    e.preventDefault();
    const p = getPoint(e);
    ctx.beginPath();
    ctx.moveTo(lastPointRef.current.x, lastPointRef.current.y);
    ctx.lineTo(p.x, p.y);
    ctx.stroke();
    lastPointRef.current = p;
  };

  const endStroke = (e: React.PointerEvent<HTMLCanvasElement>) => {
    drawingRef.current = false;
    lastPointRef.current = null;
    if (e.currentTarget.hasPointerCapture(e.pointerId)) {
      e.currentTarget.releasePointerCapture(e.pointerId);
    }
  };

  const handleConfirm = () => {
    const canvas = canvasRef.current;
    if (!canvas || !hasDrawn) return;
    const scale = Math.min(1, EXPORT_MAX_WIDTH / canvas.width);
    const out = document.createElement('canvas');
    out.width = Math.round(canvas.width * scale);
    out.height = Math.round(canvas.height * scale);
    const ctx = out.getContext('2d');
    if (!ctx) return;
    // White background so the PNG is not transparent.
    ctx.fillStyle = '#ffffff';
    ctx.fillRect(0, 0, out.width, out.height);
    ctx.drawImage(canvas, 0, 0, out.width, out.height);
    onConfirm(out.toDataURL('image/png'), new Date().toISOString());
  };

  if (!open) return null;

  return (
    <div className="fixed inset-0 z-50 flex items-end sm:items-center justify-center bg-black/60 p-0 sm:p-4">
      <div className="bg-white w-full sm:max-w-md rounded-t-2xl sm:rounded-2xl shadow-2xl max-h-[95vh] flex flex-col overflow-hidden">
        <div className="px-5 py-4 border-b border-gray-100 flex justify-between items-center shrink-0">
          <h3 className="font-playfair text-xl font-bold text-antique-brown">Doctor Acknowledgment</h3>
          <button
            type="button"
            onClick={onCancel}
            aria-label="Close"
            className="p-2 -mr-2 text-gray-400 hover:text-gray-600 rounded-full hover:bg-gray-100"
          >
            <X className="w-5 h-5" />
          </button>
        </div>

        <div className="px-5 py-4 overflow-y-auto space-y-4">
          <div className="bg-cream-100 border border-cream-300 rounded-xl p-4 text-sm space-y-2">
            <div className="flex justify-between gap-3">
              <span className="text-gray-500">Doctor / Shop</span>
              <span className="font-semibold text-gray-800 text-right break-words">{doctorName || '—'}</span>
            </div>
            <div className="flex justify-between gap-3">
              <span className="text-gray-500">Amount collected</span>
              <span className="font-bold text-ayur-red">₹{amount.toLocaleString('en-IN')}</span>
            </div>
            <div className="flex justify-between gap-3">
              <span className="text-gray-500">Payment mode</span>
              <span className="font-semibold text-gray-800">{PAYMENT_MODE_LABELS[paymentMode]}</span>
            </div>
            <div className="flex justify-between gap-3">
              <span className="text-gray-500">Date &amp; time</span>
              <span className="font-semibold text-gray-800 tabular-nums text-right">{formatDateTime(now)}</span>
            </div>
          </div>

          <p className="text-sm text-gray-700">
            I confirm that I have paid the above amount to the representative.
          </p>

          <div ref={containerRef} className="relative w-full">
            <canvas
              ref={canvasRef}
              className="block w-full rounded-lg border-2 border-dashed border-gray-300 bg-gray-50 cursor-crosshair"
              style={{ height: CANVAS_HEIGHT, touchAction: 'none' }}
              onPointerDown={handlePointerDown}
              onPointerMove={handlePointerMove}
              onPointerUp={endStroke}
              onPointerCancel={endStroke}
            />
            {!hasDrawn && (
              <span className="pointer-events-none absolute inset-0 flex items-center justify-center text-gray-300 text-lg font-playfair italic select-none">
                Sign here
              </span>
            )}
          </div>
        </div>

        <div className="px-5 py-4 border-t border-gray-100 bg-gray-50 flex gap-2 shrink-0">
          <button
            type="button"
            onClick={setupCanvas}
            disabled={!hasDrawn}
            className="flex items-center justify-center gap-1.5 px-4 py-2.5 rounded-lg border border-gray-200 bg-white text-gray-700 font-medium disabled:opacity-50"
          >
            <Eraser className="w-4 h-4" /> Clear
          </button>
          <button
            type="button"
            onClick={onCancel}
            className="flex-1 px-4 py-2.5 rounded-lg border border-gray-200 bg-white text-gray-700 font-medium hover:bg-gray-100"
          >
            Cancel
          </button>
          <button
            type="button"
            onClick={handleConfirm}
            disabled={!hasDrawn}
            className="flex-1 flex items-center justify-center gap-1.5 px-4 py-2.5 rounded-lg bg-ayur-red text-white font-bold hover:bg-ayur-red/90 disabled:opacity-50 disabled:cursor-not-allowed"
          >
            <Check className="w-4 h-4" /> {confirmLabel}
          </button>
        </div>
      </div>
    </div>
  );
};

export default SignaturePad;
