import React, { useEffect, useState } from 'react';
import { ActivityIndicator, StyleSheet, Text, TouchableOpacity, View } from 'react-native';
import BottomSheet from './BottomSheet';
import { useAuth } from '@/contexts/AuthContext';
import { useToast } from '@/contexts/ToastContext';
import { fetchMyBlocks, unblockUser } from '@/lib/safety';
import { Removable, useUndoRemove } from '@/hooks/use-undo-remove';

// 마이 › 차단 목록: 내가 차단한 사람을 보고 풀 수 있다
export default function BlockListSheet({ visible, onClose }: { visible: boolean; onClose: () => void }) {
  const { user } = useAuth();
  const toast = useToast();
  const [items, setItems] = useState<{ id: string; name: string; created_at: string }[] | null>(null);
  const [busyId, setBusyId] = useState<string | null>(null);

  useEffect(() => {
    if (!visible || !user) return;
    setItems(null);
    fetchMyBlocks(user.id).then(setItems);
  }, [visible, user?.id]);

  // 차단 해제: 목록에서 바로 사라지고 5초 안에 되돌릴 수 있다 (실제 해제는 그 뒤)
  const undoRemove = useUndoRemove(
    async (id) => (user ? unblockUser(user.id, id) : false),
    () => { if (user) fetchMyBlocks(user.id).then(setItems); },
  );
  function unblock(id: string, name: string) {
    if (!user) return;
    undoRemove.remove(id, `${name}님 차단을 풀었어요`);
  }

  return (
    <BottomSheet visible={visible} onClose={onClose} title="차단 목록">
      {items === null ? (
        <ActivityIndicator color="#5B21FF" style={{ marginVertical: 24 }} />
      ) : items.length === 0 ? (
        <Text style={styles.empty}>차단한 사람이 없어요</Text>
      ) : (
        items.map((b) => (
          <Removable key={b.id} gone={undoRemove.isHidden(b.id)}>
          <View style={styles.row}>
            <View style={{ flex: 1 }}>
              <Text style={styles.name}>{b.name}</Text>
              <Text style={styles.date}>{new Date(b.created_at).toLocaleDateString('ko-KR')}</Text>
            </View>
            <TouchableOpacity style={styles.btn} onPress={() => unblock(b.id, b.name)} disabled={busyId !== null}>
              {busyId === b.id ? <ActivityIndicator size="small" color="#5B21FF" /> : <Text style={styles.btnText}>차단 해제</Text>}
            </TouchableOpacity>
          </View>
          </Removable>
        ))
      )}
    </BottomSheet>
  );
}

const styles = StyleSheet.create({
  empty: { textAlign: 'center', color: '#736F7A', fontSize: 14, marginVertical: 24 },
  row: { flexDirection: 'row', alignItems: 'center', paddingVertical: 14, borderBottomWidth: 1, borderBottomColor: '#F1EFF4' },
  name: { fontSize: 15, fontWeight: '600', color: '#211E27' },
  date: { fontSize: 12, color: '#736F7A', marginTop: 2 },
  btn: { borderWidth: 1, borderColor: '#DFDCE5', borderRadius: 8, paddingHorizontal: 12, paddingVertical: 8, minWidth: 80, alignItems: 'center' },
  btnText: { fontSize: 13, color: '#54515A' },
});
