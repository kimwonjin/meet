import React, { createContext, useContext, useEffect, useRef, useState } from 'react';
import {
  Animated,
  Dimensions,
  KeyboardAvoidingView,
  LayoutChangeEvent,
  Modal,
  Platform,
  Pressable,
  ScrollView,
  StyleSheet,
  Text,
  TouchableOpacity,
  View,
} from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { APP_MAX_WIDTH } from '@/lib/layout';
import { recentTap } from '@/lib/tapOrigin';
import { Chevron } from '@/components/Icon';

// 화면 넘김 방식 (당근·토스처럼): 더 깊이 들어가는 화면은 오른쪽에서 들어오고,
// 닫으면 오른쪽으로 나가며 뒤 화면이 왼쪽에서 제자리로 돌아온다.
// - PushBaseProvider: 앱 전체를 감싸 '뒤 화면 살짝 밀기'를 맡는다 (탭 레이아웃에 한 번)
// - PushAllProvider: 이 안의 시트는 모두 넘김 화면으로 (마이 화면)
// - <BottomSheet push>: 이 시트만 넘김 화면으로 (회원 프로필·파트너 정보 등)
type PushBase = { base: Animated.Value; open: { current: number } };
const PushBaseContext = createContext<PushBase | null>(null);
const PushAllContext = createContext(false);
export function PushBaseProvider({ children }: { children: React.ReactNode }) {
  const base = useRef(new Animated.Value(0)).current;
  const open = useRef(0);
  const style = { flex: 1, transform: [{ translateX: base.interpolate({ inputRange: [0, 1], outputRange: [0, -70] }) }] };
  return (
    <PushBaseContext.Provider value={{ base, open }}>
      <Animated.View style={style}>{children}</Animated.View>
    </PushBaseContext.Provider>
  );
}
export function PushAllProvider({ children }: { children: React.ReactNode }) {
  return <PushAllContext.Provider value>{children}</PushAllContext.Provider>;
}
// 시트가 아닌 전체 화면(채팅방 등)도 같은 넘김 움직임을 쓰도록
export function usePushBase() {
  const ctx = useContext(PushBaseContext);
  const counted = useRef(false);
  return (opening: boolean) => {
    if (!ctx) return;
    if (opening && !counted.current) { counted.current = true; ctx.open.current += 1; }
    if (!opening && counted.current) { counted.current = false; ctx.open.current = Math.max(0, ctx.open.current - 1); }
    Animated.spring(ctx.base, { toValue: ctx.open.current > 0 ? 1 : 0, useNativeDriver: false, speed: 16, bounciness: 0 }).start();
  };
}

// 시트가 아닌 전체 화면(채팅방 등)을 넘김 방식으로 띄운다: 오른쪽에서 들어오고, 닫으면 오른쪽으로 나간다
export function PushScreen({ visible, onClose, children }: { visible: boolean; onClose: () => void; children: React.ReactNode }) {
  const p = useRef(new Animated.Value(0)).current;
  const [mounted, setMounted] = useState(visible);
  const moveBase = usePushBase();
  const w = Math.min(Dimensions.get('window').width, APP_MAX_WIDTH);
  useEffect(() => {
    moveBase(visible);
    if (visible) {
      setMounted(true);
      Animated.spring(p, { toValue: 1, useNativeDriver: false, speed: 16, bounciness: 0 }).start();
    } else if (mounted) {
      Animated.spring(p, { toValue: 0, useNativeDriver: false, speed: 22, bounciness: 0 }).start(({ finished }) => { if (finished) setMounted(false); });
    }
  }, [visible]);
  useEffect(() => () => moveBase(false), []);
  return (
    <Modal visible={mounted} transparent animationType="none" onRequestClose={onClose}>
      <Animated.View style={[StyleSheet.absoluteFill, { backgroundColor: 'rgba(0,0,0,0.12)', opacity: p }]} />
      <Animated.View style={{ flex: 1, transform: [{ translateX: p.interpolate({ inputRange: [0, 1], outputRange: [w, 0] }) }] }}>{children}</Animated.View>
    </Modal>
  );
}

interface BottomSheetProps {
  visible: boolean;
  onClose: () => void;
  title?: string;
  children: React.ReactNode;
  // 스크롤과 관계없이 시트 아래에 고정되는 영역 (다음 단계 버튼 등)
  footer?: React.ReactNode;
  // 카드를 눌러 여는 시트: 아래에서 올라오는 대신 누른 그 자리에서 커지며 열린다
  grow?: boolean;
  // 더 깊이 들어가는 화면: 오른쪽에서 들어오는 전체 화면 (뒤로가기 + 가운데 제목)
  push?: boolean;
}

// 화면 하단에서 올라오는 시트. 배경을 누르거나 ✕/뒤로가기로 닫힌다.
// 되돌릴 수 없는 액션 확인(삭제·탈퇴 등)이 아니면 모달 대신 이 컴포넌트를 쓴다.
export default function BottomSheet({ visible, onClose, title, children, footer, grow = false, push: pushProp = false }: BottomSheetProps) {
  const insets = useSafeAreaInsets();
  const pushAll = useContext(PushAllContext);
  const push = (pushProp || pushAll) && !grow;
  const screenW = Math.min(Dimensions.get('window').width, APP_MAX_WIDTH);
  const moveBase = usePushBase();
  useEffect(() => () => { if (push) moveBase(false); }, []);
  // p: 0 = 닫힘, 1 = 열림. 열리는 중에 닫으면 그 자리에서 바로 되돌아간다 (같은 값을 반대로 움직이므로)
  const p = useRef(new Animated.Value(0)).current;
  const [mounted, setMounted] = useState(visible);
  const sheetH = useRef(600);
  // grow: 연 순간의 터치 위치 → 시트 자리까지 커지며 이동 (닫을 때는 그 자리로 줄어들며 돌아감)
  const tapRef = useRef<{ x: number; y: number } | null>(null);
  const measuredRef = useRef(false);
  const dx = useRef(new Animated.Value(0)).current;
  const dy = useRef(new Animated.Value(0)).current;
  const spring = (to: number, done?: () => void) =>
    Animated.spring(p, { toValue: to, useNativeDriver: false, speed: to ? 14 : 22, bounciness: to ? 5 : 0 }).start(({ finished }) => { if (finished) done?.(); });

  useEffect(() => {
    if (push) moveBase(visible);
    if (visible) {
      if (!mounted) {
        // 새로 열 때만 위치를 다시 잡는다 (닫히던 중에 다시 열면 그 자리에서 이어서 열림)
        tapRef.current = grow ? recentTap() : null;
        measuredRef.current = false;
        p.setValue(0);
        setMounted(true);
      } else {
        spring(1);
      }
    } else if (mounted) {
      spring(0, () => setMounted(false));
    }
  }, [visible]);

  const onSheetLayout = (e: LayoutChangeEvent) => {
    const { x, y, width, height } = e.nativeEvent.layout;
    sheetH.current = height || 600;
    if (measuredRef.current) return;
    measuredRef.current = true;
    if (grow && tapRef.current) {
      dx.setValue(tapRef.current.x - (x + width / 2));
      dy.setValue(tapRef.current.y - (y + height / 2));
    }
    if (visible) spring(1);
  };

  const inv = p.interpolate({ inputRange: [0, 1], outputRange: [1, 0] });
  const sheetStyle = grow && tapRef.current
    ? {
        opacity: p.interpolate({ inputRange: [0, 0.25, 1], outputRange: [0, 1, 1] }),
        transform: [
          { translateX: Animated.multiply(dx, inv) },
          { translateY: Animated.multiply(dy, inv) },
          { scale: p.interpolate({ inputRange: [0, 1], outputRange: [0.35, 1] }) },
        ],
      }
    : push
      ? { transform: [{ translateX: Animated.multiply(inv, screenW) }] }
      : { transform: [{ translateY: Animated.multiply(inv, sheetH.current) }] };

  return (
    <Modal visible={mounted} transparent animationType="none" onRequestClose={onClose}>
      <KeyboardAvoidingView
        style={styles.flex}
        behavior={Platform.OS === 'ios' ? 'padding' : undefined}
      >
        <View style={styles.backdrop}>
          <Animated.View style={[StyleSheet.absoluteFill, styles.dim, push && styles.dimLight, { opacity: p.interpolate({ inputRange: [0, 1], outputRange: [0, 1], extrapolate: 'clamp' }) }]} />
          <Pressable style={StyleSheet.absoluteFill} onPress={onClose} accessibilityLabel="닫기" />
          <Animated.View style={[styles.sheet, push && [styles.pushSheet, { paddingTop: insets.top }], { paddingBottom: Math.max(insets.bottom, 16) }, sheetStyle]} onLayout={onSheetLayout}>
            {push ? (
              // 넘김 화면: 왼쪽 위 뒤로가기 + 가운데 제목 (지금 위치를 항상 보여 준다)
              <View style={styles.pushHeader}>
                <TouchableOpacity onPress={onClose} style={styles.back} accessibilityLabel="뒤로" hitSlop={10}>
                  <Chevron dir="left" size={26} style={{ color: '#322F38' }} />
                </TouchableOpacity>
                <Text style={styles.pushTitle} numberOfLines={1}>{title}</Text>
                <View style={styles.back} />
              </View>
            ) : (
              <>
                <View style={styles.handle} />
                <View style={styles.header}>
                  <Text style={styles.title} numberOfLines={1}>{title}</Text>
                  <TouchableOpacity onPress={onClose} style={styles.close} accessibilityLabel="닫기">
                    <Text style={styles.closeText}>✕</Text>
                  </TouchableOpacity>
                </View>
              </>
            )}
            <ScrollView
              style={styles.body}
              contentContainerStyle={styles.bodyContent}
              keyboardShouldPersistTaps="handled"
              showsVerticalScrollIndicator={false}
            >
              {children}
            </ScrollView>
            {footer ? <View style={styles.footer}>{footer}</View> : null}
          </Animated.View>
        </View>
      </KeyboardAvoidingView>
    </Modal>
  );
}

const styles = StyleSheet.create({
  flex: {
    flex: 1,
  },
  backdrop: {
    flex: 1,
    justifyContent: 'flex-end',
  },
  // 어두운 배경은 시트와 함께 서서히 (닫히는 중에도 같이 옅어진다)
  dim: { backgroundColor: 'rgba(0, 0, 0, 0.4)' },
  dimLight: { backgroundColor: 'rgba(0, 0, 0, 0.12)' },
  // 넘김 화면: 화면 전체를 덮는 새 화면 모양
  pushSheet: { flex: 1, maxHeight: '100%', height: '100%', borderTopLeftRadius: 0, borderTopRightRadius: 0 },
  pushHeader: { flexDirection: 'row', alignItems: 'center', paddingHorizontal: 8, paddingVertical: 10, borderBottomWidth: 1, borderBottomColor: '#F1EFF4' },
  back: { width: 40, alignItems: 'center', justifyContent: 'center' },
  pushTitle: { flex: 1, textAlign: 'center', fontSize: 17, fontWeight: '700', color: '#322F38' },
  sheet: {
    maxHeight: '90%',
    width: '100%',
    maxWidth: APP_MAX_WIDTH,
    alignSelf: 'center',
    backgroundColor: '#fff',
    borderTopLeftRadius: 20,
    borderTopRightRadius: 20,
  },
  handle: {
    alignSelf: 'center',
    width: 40,
    height: 4,
    borderRadius: 2,
    backgroundColor: '#DCD9E2',
    marginTop: 8,
  },
  header: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    paddingLeft: 20,
    paddingRight: 8,
    paddingTop: 8,
  },
  title: {
    flex: 1,
    fontSize: 18,
    fontWeight: '700',
    color: '#322F38',
  },
  close: {
    padding: 12,
  },
  closeText: {
    fontSize: 20,
    color: '#736F7A',
  },
  body: {
    flexGrow: 0,
    // 내용이 길면 본문만 줄어들고 아래 고정 영역은 항상 보인다
    flexShrink: 1,
  },
  footer: {
    paddingHorizontal: 20,
    paddingTop: 12,
    borderTopWidth: 1,
    borderTopColor: '#F1EFF4',
  },
  bodyContent: {
    paddingHorizontal: 20,
    paddingTop: 8,
    paddingBottom: 8,
  },
});
