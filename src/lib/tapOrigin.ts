import { Platform } from 'react-native';

// 마지막으로 누른 화면 위치 (카드 시트가 '누른 그 자리에서 커지게' 할 때 쓴다)
let last: { x: number; y: number; at: number } | null = null;

if (Platform.OS === 'web' && typeof document !== 'undefined') {
  document.addEventListener('pointerdown', (e) => { last = { x: e.clientX, y: e.clientY, at: Date.now() }; }, { capture: true, passive: true });
}

// 방금(1초 안) 누른 위치. 없으면 null
export function recentTap(): { x: number; y: number } | null {
  return last && Date.now() - last.at < 1000 ? { x: last.x, y: last.y } : null;
}
