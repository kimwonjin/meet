import React from 'react';
import { ColorValue, StyleProp, StyleSheet, Text, TextInput, TextInputProps, TextStyle, View, ViewStyle } from 'react-native';
import Ionicons from '@expo/vector-icons/Ionicons';

// 앱 전체 아이콘: 탭바와 같은 Ionicons 선(outline) 모양으로 통일한다
export type IconName = React.ComponentProps<typeof Ionicons>['name'];

export function Icon({ name, size = 18, color = '#4A4651', style }: { name: IconName; size?: number; color?: ColorValue; style?: StyleProp<TextStyle> }) {
  return <Ionicons name={name} size={size} color={color} style={style} />;
}

// 마이 메뉴 왼쪽 아이콘: 연보라 동그라미 안의 선 아이콘
export function MenuIcon({ name }: { name: IconName }) {
  return (
    <View style={s.menuCircle}>
      <Ionicons name={name} size={19} color="#5B21FF" />
    </View>
  );
}

// 버튼·제목 안 '아이콘 + 글자' (예: 채팅). 아이콘 색은 글자 색을 따른다
// text 대신 children으로 {변수}가 섞인 글도 넣을 수 있다
export function IconText({ name, text, children, style, size, numberOfLines }: { name: IconName; text?: string; children?: React.ReactNode; style?: StyleProp<TextStyle>; size?: number; numberOfLines?: number }) {
  const flat = StyleSheet.flatten(style) || {};
  const color = (flat.color as ColorValue) || '#4A4651';
  const iconSize = size ?? Math.round(((flat.fontSize as number) || 14) * 1.1);
  return (
    <View style={s.row}>
      <Ionicons name={name} size={iconSize} color={color} />
      <Text style={[style, s.shrink]} numberOfLines={numberOfLines}>{text ?? children}</Text>
    </View>
  );
}

// 화살표: ▾·▴·›·‹ 글자 대신 굵은 선 화살표. 색은 감싼 글자나 style의 color를 따른다
// size를 안 주면 style의 글자 크기보다 조금 크게 (최소 18)
export function Chevron({ dir = 'down', size, style }: { dir?: 'up' | 'down' | 'left' | 'right'; size?: number; style?: StyleProp<TextStyle> }) {
  const flat = StyleSheet.flatten(style) || {};
  const sz = size ?? Math.max(18, Math.round(((flat.fontSize as number) || 16) * 1.05));
  const name = dir === 'up' ? 'chevron-up' : dir === 'left' ? 'chevron-back' : dir === 'right' ? 'chevron-forward' : 'chevron-down';
  return <Ionicons name={name} size={sz} style={[style, { fontSize: sz, fontWeight: undefined }]} />;
}

// 돋보기 아이콘이 붙은 검색창 (placeholder에 🔍를 넣던 것을 대신한다)
export function SearchInput({ style, boxStyle, ...rest }: TextInputProps & { boxStyle?: StyleProp<ViewStyle> }) {
  return (
    <View style={[s.searchBox, boxStyle]}>
      <Ionicons name="search-outline" size={17} color="#A9A6AF" style={s.searchIcon} />
      <TextInput {...rest} style={[style, s.searchInput]} placeholderTextColor={rest.placeholderTextColor ?? '#A9A6AF'} />
    </View>
  );
}

const s = StyleSheet.create({
  menuCircle: { width: 34, height: 34, borderRadius: 17, backgroundColor: '#F1ECFF', alignItems: 'center', justifyContent: 'center', marginRight: 12 },
  row: { flexDirection: 'row', alignItems: 'center', gap: 4 },
  shrink: { flexShrink: 1 },
  searchBox: { flexDirection: 'row', alignItems: 'center', position: 'relative', flex: 1 },
  searchIcon: { position: 'absolute', left: 12, zIndex: 1 },
  searchInput: { paddingLeft: 36, flex: 1 },
});
