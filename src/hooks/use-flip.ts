import { useLayoutEffect, useRef } from 'react';
import { Platform } from 'react-native';

// 정렬이 바뀌면 각 항목이 원래 자리에서 새 자리로 미끄러지듯 움직인다 (웹)
// 항목에 {...flipProps(group, id)}를 붙이고, 정렬 기준이 바뀔 때 trigger를 바꿔 준다
export function flipProps(group: string, id: string) {
  return { dataSet: { flip: `${group}:${id}` } } as any;
}

export function useFlip(group: string, trigger: unknown) {
  const pos = useRef<Map<string, number>>(new Map());
  const prevTrigger = useRef(trigger);
  useLayoutEffect(() => {
    if (Platform.OS !== 'web' || typeof document === 'undefined') return;
    const els = Array.from(document.querySelectorAll<HTMLElement>(`[data-flip^="${group}:"]`));
    // offsetTop: 목록 안에서의 자리 (스크롤과 상관없음)
    const next = new Map(els.map((el) => [el.dataset.flip as string, el.offsetTop]));
    const changed = prevTrigger.current !== trigger;
    prevTrigger.current = trigger;
    if (changed && !window.matchMedia?.('(prefers-reduced-motion: reduce)').matches) {
      for (const el of els) {
        const before = pos.current.get(el.dataset.flip as string);
        const after = next.get(el.dataset.flip as string)!;
        if (before === undefined || Math.abs(before - after) < 2) continue;
        el.animate?.([{ transform: `translateY(${before - after}px)` }, { transform: 'translateY(0)' }], { duration: 380, easing: 'cubic-bezier(.2,.8,.2,1)' });
      }
    }
    pos.current = next;
  });
}
