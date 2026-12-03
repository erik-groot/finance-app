// Small DOM hooks.
import { useCallback, useEffect, useRef, useState } from 'preact/hooks';
import { lsGetJson, lsSet } from './state.ts';

export function useDebounced<T>(value: T, ms: number): T {
  const [v, setV] = useState(value);
  useEffect(() => {
    const t = setTimeout(() => setV(value), ms);
    return () => clearTimeout(t);
  }, [value, ms]);
  return v;
}

/** Width of an element, kept up to date with a ResizeObserver. */
export function useWidth<T extends HTMLElement>(initial = 320): [(el: T | null) => void, number] {
  const [width, setWidth] = useState(initial);
  const observer = useRef<ResizeObserver | null>(null);
  const ref = useCallback((el: T | null) => {
    observer.current?.disconnect();
    observer.current = null;
    if (!el) return;
    const measure = () => {
      const w = Math.floor(el.getBoundingClientRect().width);
      if (w > 0) setWidth((prev) => (Math.abs(prev - w) >= 1 ? w : prev));
    };
    measure();
    observer.current = new ResizeObserver(measure);
    observer.current.observe(el);
  }, []);
  useEffect(() => () => observer.current?.disconnect(), []);
  return [ref, width];
}

/**
 * Width and height of an element, kept up to date with a ResizeObserver. Used by charts in "fill"
 * mode, whose root is absolutely positioned inside a flex-grown box (so the chart's own size never
 * feeds back into the box's size).
 */
export function useSize<T extends HTMLElement>(initial = { width: 320, height: 0 }): [(el: T | null) => void, { width: number; height: number }] {
  const [size, setSize] = useState(initial);
  const observer = useRef<ResizeObserver | null>(null);
  const ref = useCallback((el: T | null) => {
    observer.current?.disconnect();
    observer.current = null;
    if (!el) return;
    const measure = () => {
      const r = el.getBoundingClientRect();
      const width = Math.floor(r.width);
      const height = Math.floor(r.height);
      if (width > 0) setSize((prev) => (Math.abs(prev.width - width) >= 1 || Math.abs(prev.height - height) >= 1 ? { width, height } : prev));
    };
    measure();
    observer.current = new ResizeObserver(measure);
    observer.current.observe(el);
  }, []);
  useEffect(() => () => observer.current?.disconnect(), []);
  return [ref, size];
}

/** useState mirrored to localStorage (per-device UI preferences such as a chart range). */
export function useStoredState<T>(key: string, initial: T): [T, (v: T) => void] {
  const [v, setV] = useState<T>(() => lsGetJson<T>(key, initial));
  const set = useCallback((next: T) => {
    setV(next);
    lsSet(key, JSON.stringify(next));
  }, [key]);
  return [v, set];
}

/** Call `onHit` when the sentinel scrolls into view (infinite scroll). */
export function useInView(onHit: () => void, enabled: boolean): (el: Element | null) => void {
  const cb = useRef(onHit);
  cb.current = onHit;
  const obs = useRef<IntersectionObserver | null>(null);
  useEffect(() => () => obs.current?.disconnect(), []);
  return useCallback((el: Element | null) => {
    obs.current?.disconnect();
    obs.current = null;
    if (!el || !enabled) return;
    obs.current = new IntersectionObserver((entries) => {
      if (entries.some((e) => e.isIntersecting)) cb.current();
    }, { rootMargin: '600px 0px' });
    obs.current.observe(el);
  }, [enabled]);
}
