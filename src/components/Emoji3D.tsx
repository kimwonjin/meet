import React from 'react';
import { Image, ImageStyle, StyleProp } from 'react-native';

// 입체(3D) 감정 이모지: 문장 끝 반가움·축하 표현용. 어느 휴대폰에서나 같은 모양으로 보인다
// 그림: Microsoft Fluent Emoji 3D (MIT) · assets/emoji
const SRC = {
  wave: require('../../assets/emoji/1f44b.webp'), // 👋
  thumbs: require('../../assets/emoji/1f44d.webp'), // 👍
  letter: require('../../assets/emoji/1f48c.webp'), // 💌
  clap: require('../../assets/emoji/1f44f.webp'), // 👏
};
export type Emoji3DName = keyof typeof SRC;

// 글 안에 넣어도 되고(인라인) 글 옆에 두어도 된다. size는 보통 글자 크기의 1.3배
export default function Emoji3D({ name, size = 22, style }: { name: Emoji3DName; size?: number; style?: StyleProp<ImageStyle> }) {
  return <Image source={SRC[name]} style={[{ width: size, height: size, marginLeft: 4, marginBottom: -Math.round(size * 0.18) }, style]} accessibilityIgnoresInvertColors accessible={false} />;
}
