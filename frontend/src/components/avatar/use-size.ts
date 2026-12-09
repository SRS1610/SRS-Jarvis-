"use client";

import { useCallback, useRef, useState } from "react";

export interface Size {
  width: number;
  height: number;
}

/** Tracks an element's size. Returns a ref callback to attach and the latest size. */
export function useSize<T extends HTMLElement>(): [(el: T | null) => void, Size] {
  const [size, setSize] = useState<Size>({ width: 0, height: 0 });
  const observer = useRef<ResizeObserver | null>(null);
  const attach = useCallback((el: T | null) => {
    observer.current?.disconnect();
    observer.current = null;
    if (!el) return;
    const read = () => {
      const width = el.clientWidth;
      const height = el.clientHeight;
      setSize((s) => (s.width === width && s.height === height ? s : { width, height }));
    };
    observer.current = new ResizeObserver(read);
    observer.current.observe(el);
    read();
  }, []);
  return [attach, size];
}
