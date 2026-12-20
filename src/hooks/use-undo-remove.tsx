import React, { useEffect, useRef, useState } from 'react';
import { Animated, LayoutChangeEvent, View } from 'react-native';
import { useToast } from '@/contexts/ToastContext';

const UNDO_MS = 5000;

// 지운 항목은 눈앞에서 사라지고, 토스트의 [되돌리기]를 누르면 원래 자리로 돌아온다
// 실제로 지우는 건 5초 뒤 (그 안에 되돌리면 아무것도 지워지지 않음). 화면을 떠나면 바로 지운다
export function useUndoRemove(commit: (id: string) => Promise<boolean | void>, onCommitted?: () => void) {
  const toast = useToast();
  const [hidden, setHidden] = useState<Set<string>>(new Set());
  const timers = useRef<Map<string, ReturnType<typeof setTimeout>>>(new Map());
  const commitRef = useRef(commit);
  commitRef.current = commit;

  const finish = async (id: string) => {
    timers.current.delete(id);
    const ok = await commitRef.current(id);
    if (ok === false) {
      toast.show('지우지 못했어요. 잠시 후 다시 시도해 주세요', 'error');
      setHidden((h) => { const n = new Set(h); n.delete(id); return n; });
      return;
    }
    onCommitted?.();
    setHidden((h) => { const n = new Set(h); n.delete(id); return n; });
  };

  const undo = (id: string) => {
    const t = timers.current.get(id);
    if (t) clearTimeout(t);
    timers.current.delete(id);
    setHidden((h) => { const n = new Set(h); n.delete(id); return n; });
  };

  const remove = (id: string, message: string) => {
    setHidden((h) => new Set(h).add(id));
    timers.current.set(id, setTimeout(() => finish(id), UNDO_MS));
    toast.show(message, 'info', { label: '되돌리기', onPress: () => undo(id) });
  };

  // 화면을 떠나면 기다리던 삭제를 바로 마친다
  useEffect(() => () => {
    for (const [id, t] of timers.current) { clearTimeout(t); commitRef.current(id); }
    timers.current.clear();
  }, []);

  return { hidden, remove, isHidden: (id: string) => hidden.has(id) };
}

// 사라짐·되돌아옴 움직임: 옆으로 밀리며 옅어지고 높이가 접힌다 (되돌리면 반대로)
export function Removable({ gone, children }: { gone: boolean; children: React.ReactNode }) {
  const v = useRef(new Animated.Value(gone ? 0 : 1)).current;
  const [h, setH] = useState<number | null>(null);
  useEffect(() => {
    Animated.timing(v, { toValue: gone ? 0 : 1, duration: gone ? 220 : 260, useNativeDriver: false }).start();
  }, [gone]);
  const onLayout = (e: LayoutChangeEvent) => { if (!gone && h === null) setH(e.nativeEvent.layout.height); };
  return (
    <Animated.View
      pointerEvents={gone ? 'none' : 'auto'}
      style={{
        opacity: v,
        transform: [{ translateX: v.interpolate({ inputRange: [0, 1], outputRange: [-40, 0] }) }],
        ...(h !== null ? { maxHeight: v.interpolate({ inputRange: [0, 1], outputRange: [0, h + 20] }), overflow: 'hidden' as const } : null),
      }}
    >
      <View onLayout={onLayout}>{children}</View>
    </Animated.View>
  );
}
