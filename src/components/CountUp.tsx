import React, { useEffect, useRef, useState } from 'react';
import { Text, TextProps } from 'react-native';

// 숫자가 바뀌면 이전 숫자에서 새 숫자까지 촤라락 올라가며(내려가며) 바뀐다
// format: 화면에 보일 글자로 바꾸는 함수 (예: n => `${n}명`)
export default function CountUp({ value, format = (n) => String(n), duration = 600, ...rest }: { value: number; format?: (n: number) => string; duration?: number } & TextProps) {
  const [shown, setShown] = useState(value);
  const fromRef = useRef(value);
  const rafRef = useRef<number | null>(null);

  useEffect(() => {
    const from = fromRef.current;
    const to = value;
    if (from === to) return;
    const start = Date.now();
    const step = () => {
      const t = Math.min(1, (Date.now() - start) / duration);
      const eased = 1 - Math.pow(1 - t, 3); // 처음엔 빠르게, 끝에서 천천히
      const cur = Math.round(from + (to - from) * eased);
      setShown(cur);
      if (t < 1) rafRef.current = requestAnimationFrame(step);
      else fromRef.current = to;
    };
    if (rafRef.current) cancelAnimationFrame(rafRef.current);
    rafRef.current = requestAnimationFrame(step);
    return () => { if (rafRef.current) cancelAnimationFrame(rafRef.current); fromRef.current = to; };
  }, [value, duration]);

  return <Text {...rest}>{format(shown)}</Text>;
}
