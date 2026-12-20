import React, { useState } from 'react';
import { ActivityIndicator, Image, Platform, Share, StyleSheet, Text, TouchableOpacity, View } from 'react-native';
import { Icon, IconText } from '@/components/Icon';
import { supabase } from '@/lib/supabase';
import { formatRegions, partnerIntro } from '@/lib/format';
import { feeText } from '@/lib/fee';
import * as Clipboard from 'expo-clipboard';
import BottomSheet from './BottomSheet';
import { useAuth } from '@/contexts/AuthContext';
import { useToast } from '@/contexts/ToastContext';
import { codeUrl, fetchInviteStats, fetchShareTemplates, getInviteCode, inviteMessage, inviteUrl, InviteStats } from '@/lib/invite';
import InviteQr from './InviteQr';
import ShareTemplates from './ShareTemplates';
import InviteStatsView from './InviteStatsView';

// 마이 › 광고하기: 회원 후보에게 나에게 바로 연결되는 초대 링크를 보낸다 (홍보 도구를 이 화면에 모은다)
export default function InviteSheet({ visible, onClose, partnerName }: { visible: boolean; onClose: () => void; partnerName: string }) {
  const { user } = useAuth();
  const toast = useToast();
  const [busy, setBusy] = useState(false);
  // 부가 도구는 접어 두고 하나씩 펼친다 (한 화면 한 가지 주요 행동)
  const [openTool, setOpenTool] = useState<string | null>(null);
  // 문구 표가 아직 없으면(DB 준비 전) 홍보 문구 칸을 숨긴다
  const [hasTemplates, setHasTemplates] = useState(false);
  // 코드 링크(/c/코드)와 성과. DB 준비 전이면 예전 링크(/invite?p=)를 쓰고 성과 칸은 숨긴다
  const [code, setCode] = useState<string | null>(null);
  const [stats, setStats] = useState<InviteStats | null>(null);
  // 링크 미리보기 예시에 쓸 내 파트너 정보 (회사명·소개·지역·비용)
  const [me, setMe] = useState<any | null>(null);
  React.useEffect(() => {
    if (!visible || !user) return;
    fetchShareTemplates().then((t) => setHasTemplates(t.length > 0));
    getInviteCode(user.id).then(setCode);
    fetchInviteStats(user.id).then(setStats);
    supabase.from('connectors').select('*').eq('id', user.id).maybeSingle().then(({ data }) => setMe(data));
  }, [visible, user?.id]);
  if (!user) return null;
  const url = code ? codeUrl(code) : inviteUrl(user.id);
  const message = inviteMessage(partnerName, user.id, url);

  async function copy(text: string, done: string) {
    try {
      await Clipboard.setStringAsync(text);
      toast.show(done, 'success');
    } catch {
      toast.show('복사하지 못했어요. 링크를 길게 눌러 복사해주세요', 'error');
    }
  }

  async function share() {
    if (busy) return;
    setBusy(true);
    try {
      const canShareWeb = Platform.OS !== 'web' || (typeof navigator !== 'undefined' && !!(navigator as any).share);
      if (canShareWeb) {
        await Share.share({ message, url: Platform.OS === 'ios' ? url : undefined });
      } else {
        // 공유 기능이 없는 PC 브라우저는 초대 문구를 복사해 준다
        await copy(message, '초대 문구를 복사했어요. 카톡이나 문자에 붙여넣어 보내세요');
      }
    } catch {
      // 사용자가 공유 창을 닫은 경우
    } finally {
      setBusy(false);
    }
  }

  return (
    <BottomSheet visible={visible} onClose={onClose} title="광고하기">
      <Text style={styles.section}>내 초대 링크</Text>
      <Text style={styles.lead}>링크를 받은 사람이 가입하면 <Text style={styles.bold}>나에게 바로 연결</Text>돼요. 카톡·문자로 보내보세요.</Text>

      {/* 받는 사람 채팅방에서 보이는 모습 (실루엣): 보낸 글 + 링크 미리보기 카드 */}
      <LinkPreviewMock message={message} url={url} code={code} me={me} partnerName={partnerName} />

      <TouchableOpacity style={[styles.primary, busy && styles.disabled]} onPress={share} disabled={busy} accessibilityLabel="초대장 공유하기">
        {busy ? <ActivityIndicator color="#fff" /> : <IconText name="mail-outline" style={styles.primaryText}>초대장 보내기</IconText>}
      </TouchableOpacity>
      <TouchableOpacity style={styles.secondary} onPress={() => copy(url, '초대 링크를 복사했어요')}>
        <Text style={styles.secondaryText}>링크만 복사하기</Text>
      </TouchableOpacity>

      <Text style={styles.toolsTitle}>더 많은 홍보 도구</Text>
      <ToolSection id="qr" title="QR 코드" sub="모임 공지·명함에 넣기" openTool={openTool} setOpenTool={setOpenTool}>
        <InviteQr url={url} fileName="dodoinyeon-invite-qr" />
      </ToolSection>
      {hasTemplates && (
        <ToolSection id="templates" title="홍보 문구" sub="상황별 문구를 복사해서 보내기" openTool={openTool} setOpenTool={setOpenTool}>
          <ShareTemplates link={url} />
        </ToolSection>
      )}
      {stats && (
        <ToolSection id="stats" title="초대 성과" sub="링크를 연 사람과 가입 신청 수" openTool={openTool} setOpenTool={setOpenTool}>
          <InviteStatsView stats={stats} />
        </ToolSection>
      )}
      <Text style={styles.help}>받은 사람이 링크를 열면 파트너 소개와 함께 가입 화면이 나와요. 가입하면 내 회원 탭의 '대기중'에 가입 요청이 들어와요.</Text>
    </BottomSheet>
  );
}

const styles = StyleSheet.create({
  toolsTitle: { fontSize: 13, fontWeight: '700', color: '#6E6A75', marginTop: 20, marginBottom: 8 },
  section: { fontSize: 15, fontWeight: '700', color: '#211E27', marginBottom: 8 },
  lead: { fontSize: 14, color: '#434049', lineHeight: 21, marginBottom: 14 },
  bold: { fontWeight: '700', color: '#5B21FF' },
  preview: { backgroundColor: '#F7F4FF', borderRadius: 12, padding: 14, marginBottom: 18 },
  previewLabel: { fontSize: 12, color: '#8B7BC8', marginBottom: 6, fontWeight: '600' },
  previewText: { fontSize: 13, color: '#322F38', lineHeight: 20 },
  primary: { backgroundColor: '#5B21FF', borderRadius: 12, paddingVertical: 15, alignItems: 'center' },
  primaryText: { color: '#fff', fontSize: 15, fontWeight: '700' },
  disabled: { opacity: 0.6 },
  secondary: { alignItems: 'center', paddingVertical: 14 },
  secondaryText: { fontSize: 14, color: '#5B21FF', fontWeight: '600' },
  help: { fontSize: 12, color: '#736F7A', lineHeight: 18, textAlign: 'center' },
});

function LinkPreviewMock({ message, url, code, me, partnerName }: { message: string; url: string; code: string | null; me: any; partnerName: string }) {
  const origin = (() => { try { return new URL(url).origin; } catch { return ''; } })();
  const fallback = `${origin}/og-invite.png`;
  const [img, setImg] = useState(code ? `${origin}/api/og/connector/${code}` : fallback);
  React.useEffect(() => { setImg(code ? `${origin}/api/og/connector/${code}` : fallback); }, [code, origin]);
  const name = me?.business_name || partnerName;
  const regions = formatRegions(me?.main_region);
  const desc = partnerIntro(me) || [me?.career, regions ? `${regions} 지역` : '', feeText(me?.fee_per_session) ? `1회 ${feeText(me?.fee_per_session)}` : ''].filter(Boolean).join(' · ') || '가입하면 이 파트너에게 바로 연결돼요.';
  const host = origin.replace(/^https?:\/\//, '');
  return (
    <View style={mock.wrap}>
      <View style={mock.labelRow}>
        <Icon name="phone-portrait-outline" size={14} color="#8B7BC8" />
        <Text style={mock.label}>받는 사람 채팅방에서는 이렇게 보여요 (예시)</Text>
      </View>
      <View style={mock.chat}>
        <View style={mock.bubble}>
          <Text style={mock.msg} selectable>{message}</Text>
        </View>
        <View style={mock.card}>
          <Image source={{ uri: img }} onError={() => { if (img !== fallback) setImg(fallback); }} style={mock.img} resizeMode="cover" accessibilityLabel="링크 미리보기 그림" />
          <View style={mock.cardBody}>
            <Text style={mock.cardTitle} numberOfLines={1}>{name} 파트너의 두두인연 초대장</Text>
            <Text style={mock.cardDesc} numberOfLines={1}>{desc}</Text>
            <Text style={mock.cardHost} numberOfLines={1}>{host}</Text>
          </View>
        </View>
      </View>
      <Text style={mock.note}>카톡·문자 앱마다 모양이 조금 달라요. 그림과 제목은 파트너 소개를 바탕으로 자동으로 만들어져요.</Text>
    </View>
  );
}

const mock = StyleSheet.create({
  wrap: { marginBottom: 16 },
  labelRow: { flexDirection: 'row', alignItems: 'center', justifyContent: 'center', gap: 4, marginBottom: 6 },
  label: { fontSize: 12, color: '#8B7BC8', fontWeight: '600' },
  // 채팅방 바탕: 특정 메신저를 흉내 내지 않는 연한 회색. 실제 크기보다 작게(약 60%) 줄여 모양만 보여 준다
  chat: { width: '100%', maxWidth: 280, alignSelf: 'center', backgroundColor: '#EEF0F4', borderRadius: 12, paddingVertical: 10, paddingHorizontal: 10, alignItems: 'flex-end', gap: 4 },
  bubble: { maxWidth: '88%', backgroundColor: '#fff', borderRadius: 10, borderTopRightRadius: 3, paddingHorizontal: 9, paddingVertical: 6 },
  msg: { fontSize: 10.5, color: '#322F38', lineHeight: 15 },
  card: { width: '76%', backgroundColor: '#fff', borderRadius: 9, overflow: 'hidden' },
  img: { width: '100%', aspectRatio: 1200 / 630, backgroundColor: '#F7F4FF' },
  cardBody: { paddingHorizontal: 8, paddingVertical: 6, gap: 1 },
  cardTitle: { fontSize: 10.5, fontWeight: '700', color: '#211E27' },
  cardDesc: { fontSize: 9.5, color: '#65626B', lineHeight: 13 },
  cardHost: { fontSize: 9, color: '#A09CA8', marginTop: 1 },
  note: { fontSize: 11, color: '#A09CA8', marginTop: 6, lineHeight: 16, textAlign: 'center' },
});

function ToolSection({ id, title, sub, openTool, setOpenTool, children }: {
  id: string; title: string; sub: string; openTool: string | null; setOpenTool: (v: string | null) => void; children: React.ReactNode;
}) {
  const open = openTool === id;
  return (
    <View style={toolStyles.wrap}>
      <TouchableOpacity style={toolStyles.head} onPress={() => setOpenTool(open ? null : id)} accessibilityLabel={`${title} ${open ? '접기' : '펼치기'}`}>
        <View style={{ flex: 1 }}>
          <Text style={toolStyles.title}>{title}</Text>
          <Text style={toolStyles.sub}>{sub}</Text>
        </View>
        <Icon name={open ? 'chevron-up' : 'chevron-down'} size={22} color="#736F7A" />
      </TouchableOpacity>
      {open && <View style={toolStyles.body}>{children}</View>}
    </View>
  );
}

const toolStyles = StyleSheet.create({
  wrap: { borderWidth: 1, borderColor: '#EDEBF0', borderRadius: 12, marginBottom: 10, overflow: 'hidden' },
  head: { flexDirection: 'row', alignItems: 'center', paddingVertical: 14, paddingHorizontal: 14 },
  title: { fontSize: 15, fontWeight: '600', color: '#211E27' },
  sub: { fontSize: 12, color: '#736F7A', marginTop: 2 },
  arrow: { fontSize: 14, color: '#736F7A' },
  body: { paddingHorizontal: 14, paddingBottom: 16 },
});
