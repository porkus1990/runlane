import { useLayoutEffect, useRef } from 'react';

/** A PNG stores integer pixels. Preserve fractional CSS capture bounds when
 * supplied and snap a 1:1 screenshot to the display grid to avoid blurring text.
 * Larger and smaller images retain the browser's normal resampling. */
export function ReviewImage({
  src,
  alt,
  size,
  onError,
}: {
  src: string;
  alt: string;
  size?: { width: number; height: number } | undefined;
  onError: () => void;
}) {
  const ref = useRef<HTMLImageElement>(null);
  useLayoutEffect(() => {
    const image = ref.current!;
    const frame = image.parentElement!;
    const fit = () => {
      const w = image.naturalWidth,
        h = image.naturalHeight;
      if (!w || !h) return;
      // Ignore metadata inconsistent with the actual screenshot, including the
      // other side of a before/after pair captured with a different viewport.
      const ratio =
        size && Math.abs(h - (size.height * w) / size.width) <= 1 + h / w
          ? size
          : { width: w, height: h };
      frame.style.aspectRatio = ratio.width + ' / ' + ratio.height;
      const box = frame.getBoundingClientRect();
      const scale = window.devicePixelRatio;
      if (Math.abs(box.width * scale - w) > 1 || Math.abs(box.height * scale - h) > 1) {
        image.style.cssText = 'width:100%';
        return;
      }
      const snap = (v: number) => Math.round(v * scale) / scale - Math.round(v);
      image.style.cssText =
        'position:absolute;left:0;top:0;max-width:none;transform-origin:top left;image-rendering:pixelated';
      image.style.width = w + 'px';
      image.style.transform =
        'translate(' + snap(box.x) + 'px,' + snap(box.y) + 'px) scale(' + 1 / scale + ')';
    };
    const observer = new ResizeObserver(fit);
    observer.observe(frame);
    image.addEventListener('load', fit);
    window.addEventListener('resize', fit);
    if (image.complete) fit();
    return () => {
      observer.disconnect();
      image.removeEventListener('load', fit);
      window.removeEventListener('resize', fit);
    };
  }, [src, size]);
  return (
    <div style={{ position: 'relative', overflow: 'hidden' }}>
      <img ref={ref} src={src} alt={alt} onError={onError} style={{ width: '100%' }} />
    </div>
  );
}
