import { Platform } from 'react-native';

// 자석 버튼 (웹 · 마우스가 있는 화면에서만): 마우스가 주요 버튼(강조색 버튼) 위에 있으면 버튼이 마우스 쪽으로 살짝 끌려온다
// 버튼마다 코드를 고치지 않도록, 강조색 배경을 가진 누를 수 있는 요소를 찾아서 적용한다
// transform 대신 CSS translate를 써서 '눌림(작아짐)' 효과와 겹치지 않는다
const ACCENT = 'rgb(91, 33, 255)';
const PULL = 0.18; // 마우스와 버튼 가운데 거리의 18%만큼
const MAX = 6; // 최대 6px

if (Platform.OS === 'web' && typeof window !== 'undefined' && window.matchMedia?.('(hover: hover) and (pointer: fine)').matches
  && !window.matchMedia('(prefers-reduced-motion: reduce)').matches) {
  let current: HTMLElement | null = null;
  const release = (el: HTMLElement) => {
    el.style.transition = 'translate .35s cubic-bezier(.34,1.6,.64,1)';
    el.style.translate = '0px 0px';
  };
  document.addEventListener('pointermove', (e) => {
    if (e.pointerType !== 'mouse') return;
    const t = (e.target as HTMLElement | null)?.closest?.('[tabindex="0"]') as HTMLElement | null;
    const btn = t && t.getAttribute('aria-disabled') !== 'true' && getComputedStyle(t).backgroundColor === ACCENT ? t : null;
    if (current && current !== btn) { release(current); current = null; }
    if (!btn) return;
    current = btn;
    const r = btn.getBoundingClientRect();
    const clamp = (v: number) => Math.max(-MAX, Math.min(MAX, v));
    btn.style.transition = 'translate .12s ease-out';
    btn.style.translate = `${clamp((e.clientX - (r.left + r.width / 2)) * PULL)}px ${clamp((e.clientY - (r.top + r.height / 2)) * PULL)}px`;
  }, { passive: true });
  document.addEventListener('pointerleave', () => { if (current) { release(current); current = null; } });
}

export {};
