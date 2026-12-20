import React, { useEffect, useRef } from 'react';
import {
  Animated,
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

interface BottomSheetProps {
  visible: boolean;
  onClose: () => void;
  title?: string;
  children: React.ReactNode;
  // 스크롤과 관계없이 시트 아래에 고정되는 영역 (다음 단계 버튼 등)
  footer?: React.ReactNode;
  // 카드를 눌러 여는 시트: 아래에서 올라오는 대신 누른 그 자리에서 커지며 열린다
  grow?: boolean;
}

// 화면 하단에서 올라오는 시트. 배경을 누르거나 ✕/뒤로가기로 닫힌다.
// 되돌릴 수 없는 액션 확인(삭제·탈퇴 등)이 아니면 모달 대신 이 컴포넌트를 쓴다.
export default function BottomSheet({ visible, onClose, title, children, footer, grow = false }: BottomSheetProps) {
  const insets = useSafeAreaInsets();
  // grow: 연 순간의 터치 위치 → 시트 자리까지 커지며 이동
  const v = useRef(new Animated.Value(1)).current;
  const tapRef = useRef<{ x: number; y: number } | null>(null);
  const offset = useRef({ dx: 0, dy: 0 });
  const startedRef = useRef(false);
  const dx = useRef(new Animated.Value(0)).current;
  const dy = useRef(new Animated.Value(0)).current;
  useEffect(() => {
    if (!grow) return;
    if (visible) {
      tapRef.current = recentTap();
      startedRef.current = false;
      v.setValue(tapRef.current ? 0 : 1);
    }
  }, [visible, grow]);
  const onSheetLayout = (e: LayoutChangeEvent) => {
    if (!grow || startedRef.current || !tapRef.current) return;
    startedRef.current = true;
    const { x, y, width, height } = e.nativeEvent.layout;
    offset.current = { dx: tapRef.current.x - (x + width / 2), dy: tapRef.current.y - (y + height / 2) };
    dx.setValue(offset.current.dx);
    dy.setValue(offset.current.dy);
    Animated.spring(v, { toValue: 1, useNativeDriver: false, speed: 14, bounciness: 6 }).start();
  };
  const growStyle = grow
    ? {
        opacity: v.interpolate({ inputRange: [0, 0.25, 1], outputRange: [0, 1, 1] }),
        transform: [
          { translateX: Animated.multiply(dx, v.interpolate({ inputRange: [0, 1], outputRange: [1, 0] })) },
          { translateY: Animated.multiply(dy, v.interpolate({ inputRange: [0, 1], outputRange: [1, 0] })) },
          { scale: v.interpolate({ inputRange: [0, 1], outputRange: [0.35, 1] }) },
        ],
      }
    : null;

  return (
    <Modal visible={visible} transparent animationType={grow ? 'fade' : 'slide'} onRequestClose={onClose}>
      <KeyboardAvoidingView
        style={styles.flex}
        behavior={Platform.OS === 'ios' ? 'padding' : undefined}
      >
        <View style={styles.backdrop}>
          <Pressable style={StyleSheet.absoluteFill} onPress={onClose} accessibilityLabel="닫기" />
          <Animated.View style={[styles.sheet, { paddingBottom: Math.max(insets.bottom, 16) }, growStyle]} onLayout={onSheetLayout}>
            <View style={styles.handle} />
            <View style={styles.header}>
              <Text style={styles.title} numberOfLines={1}>{title}</Text>
              <TouchableOpacity onPress={onClose} style={styles.close} accessibilityLabel="닫기">
                <Text style={styles.closeText}>✕</Text>
              </TouchableOpacity>
            </View>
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
    backgroundColor: 'rgba(0, 0, 0, 0.4)',
  },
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
