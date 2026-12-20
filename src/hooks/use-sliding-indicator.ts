import { useEffect, useRef, useState } from 'react';
import { Animated, LayoutChangeEvent } from 'react-native';

// 탭 아래 밑줄(또는 선택 배경)이 고른 탭으로 미끄러지듯 따라가게 한다
// 사용: 각 탭에 onLayout={onItemLayout(key)}, 컨테이너 안에 <Animated.View style={[내 모양, indicatorStyle]} />
export function useSlidingIndicator(activeKey: string) {
  const layouts = useRef<Record<string, { x: number; width: number }>>({});
  const x = useRef(new Animated.Value(0)).current;
  const w = useRef(new Animated.Value(0)).current;
  const [ready, setReady] = useState(false);
  const readyRef = useRef(false);

  const move = (animate: boolean) => {
    const l = layouts.current[activeKey];
    if (!l) return;
    if (!animate || !readyRef.current) {
      x.setValue(l.x);
      w.setValue(l.width);
      readyRef.current = true;
      setReady(true);
      return;
    }
    // 살짝 튕기며 도착 (너무 길게 흔들리지 않게)
    Animated.parallel([
      Animated.spring(x, { toValue: l.x, useNativeDriver: false, speed: 16, bounciness: 5 }),
      Animated.spring(w, { toValue: l.width, useNativeDriver: false, speed: 16, bounciness: 5 }),
    ]).start();
  };

  useEffect(() => { move(true); }, [activeKey]);

  const onItemLayout = (key: string) => (e: LayoutChangeEvent) => {
    const { x: lx, width } = e.nativeEvent.layout;
    layouts.current[key] = { x: lx, width };
    if (key === activeKey) move(false);
  };

  const indicatorStyle = { position: 'absolute' as const, left: 0, width: w, transform: [{ translateX: x }], opacity: ready ? 1 : 0 };
  return { onItemLayout, indicatorStyle };
}
