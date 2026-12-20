import React, { useState, useEffect, useCallback } from 'react';
import BottomSheet from '@/components/BottomSheet';
import { IconText, Chevron } from '@/components/Icon';
import SkeletonScreen from '@/components/Skeleton';
import { usePullRefresh } from '@/hooks/use-pull-refresh';
import { View, Text, StyleSheet, ActivityIndicator, FlatList, TouchableOpacity, TextInput } from 'react-native';
import { Redirect, useFocusEffect, useLocalSearchParams } from 'expo-router';
import { partnerIntro } from '@/lib/format';
import { reportDeadline } from '@/lib/reportDeadline';
import { CONTACT_HIT_LABEL, findContact } from '@/lib/contactGuard';
import { withholding, WITHHOLDING_LABEL } from '@/lib/tax';
import { supabase } from '@/lib/supabase';
import { useToast } from '@/contexts/ToastContext';
import { useAuth } from '@/contexts/AuthContext';
import { createNotification } from '@/lib/notifications';
import { closeOpenMatchesOf } from '@/lib/safety';
import { useConfirm } from '@/contexts/ConfirmContext';
import ExportSheet from '@/components/ExportSheet';
import NotificationBell from '@/components/NotificationBell';
import { getRefundable } from '@/lib/refunds';

type Segment = 'settlements' | 'approvals' | 'withdrawals' | 'refunds' | 'reports';

export default function SettlementsScreen() {
  const toast = useToast();
  const { user } = useAuth();
  const confirm = useConfirm();
  const [settlements, setSettlements] = useState<any[]>([]);
  const [pendingConnectors, setPendingConnectors] = useState<any[]>([]);
  const [withdrawals, setWithdrawals] = useState<any[]>([]);
  const [refunds, setRefunds] = useState<any[]>([]);
  const [reports, setReports] = useState<any[]>([]);
  // 파트너가 준 무료 이용권 (파트너별 준 횟수·사용 횟수)
  const [freeGifts, setFreeGifts] = useState<{ id: string; name: string; given: number; sessions: number; used: number }[]>([]);
  // 파트너 소개 글 검수 대기 (add_ads_kit.sql 실행 전에는 비어 있다)
  const [profileReviews, setProfileReviews] = useState<any[]>([]);
  const [rejectTarget, setRejectTarget] = useState<{ id: string; name: string } | null>(null);
  const [rejectReason, setRejectReason] = useState('');
  const [suspendTarget, setSuspendTarget] = useState<{ id: string; name: string; reason: string } | null>(null);
  const [loading, setLoading] = useState(true);
  const [segment, setSegment] = useState<Segment>('settlements');
  const [exportOpen, setExportOpen] = useState(false);
  // 현황 탭의 '지금 처리할 일'에서 들어오면 그 칸을 연다
  const { segment: segParam } = useLocalSearchParams<{ segment?: string }>();
  useEffect(() => {
    if (segParam && ['settlements', 'approvals', 'withdrawals', 'refunds', 'reports'].includes(segParam)) setSegment(segParam as Segment);
  }, [segParam]);
  const [processingId, setProcessingId] = useState<string | null>(null);

  useEffect(() => {
    fetchAll();
  }, []);

  useFocusEffect(
    useCallback(() => {
      fetchAll();
    }, [])
  );
  const pullRefresh = usePullRefresh(() => fetchAll());

  async function fetchAll() {
    await Promise.all([fetchSettlements(), fetchFreeGifts(), fetchPendingConnectors(), fetchProfileReviews(), fetchWithdrawals(), fetchRefunds(), fetchReports()]);
    setLoading(false);
  }

  async function fetchSettlements() {
    try {
      const { data, error } = await supabase
        .from('settlements')
        .select('*')
        .order('created_at', { ascending: false });

      if (error) throw error;

      const userIds = [...new Set((data || []).flatMap((s: any) => [s.hopeful_id, s.connector_id]))];
      const { data: users } = await supabase.from('users').select('id, name').in('id', userIds.length ? userIds : ['00000000-0000-0000-0000-000000000000']);

      const enriched = (data || []).map((s: any) => ({
        ...s,
        hopeful_name: (users || []).find((u: any) => u.id === s.hopeful_id)?.name || '회원',
        connector_name: (users || []).find((u: any) => u.id === s.connector_id)?.name || '파트너',
      }));

      setSettlements(enriched);
    } catch (error) {
      console.error('Error fetching settlements:', error);
    }
  }

  async function fetchFreeGifts() {
    const { data, error } = await supabase.from('payments').select('connector_id, session_count, sessions_remaining, refunded_sessions').eq('pg_provider', 'free_gift');
    if (error || !data?.length) return setFreeGifts([]);
    const ids = [...new Set(data.map((p: any) => p.connector_id))];
    const { data: users } = await supabase.from('users').select('id, name').in('id', ids);
    setFreeGifts(
      ids
        .map((id) => {
          const rows = data.filter((p: any) => p.connector_id === id);
          return {
            id,
            name: (users || []).find((u: any) => u.id === id)?.name || '파트너',
            given: rows.length,
            sessions: rows.reduce((n: number, p: any) => n + (p.session_count || 0), 0),
            used: rows.reduce((n: number, p: any) => n + (p.session_count - p.sessions_remaining - (p.refunded_sessions || 0)), 0),
          };
        })
        .sort((a, b) => b.given - a.given)
    );
  }

  async function fetchPendingConnectors() {
    try {
      const { data, error } = await supabase
        .from('connectors')
        .select('*')
        .eq('status', 'pending');
      if (error) throw error;

      const ids = (data || []).map((c: any) => c.id);
      const { data: users } = await supabase.from('users').select('id, name, phone, withdrawn_at').in('id', ids.length ? ids : ['00000000-0000-0000-0000-000000000000']);

      // 신청 후 탈퇴한 사람은 심사 목록에서 뺀다 (승인하면 사라진 계정이 파트너가 된다)
      const enriched = (data || []).filter((c: any) => !(users || []).find((u: any) => u.id === c.id)?.withdrawn_at).map((c: any) => ({
        ...c,
        name: (users || []).find((u: any) => u.id === c.id)?.name || '신청자',
        phone: (users || []).find((u: any) => u.id === c.id)?.phone || '-',
      }));
      setPendingConnectors(enriched);
    } catch (error) {
      console.error('Error fetching pending connectors:', error);
    }
  }

  async function fetchProfileReviews() {
    const { data, error } = await supabase
      .from('connectors')
      .select('id, career, intro, service_description, pending_profile, profile_status')
      .eq('profile_status', 'PENDING');
    if (error) {
      setProfileReviews([]);
      return;
    }
    const ids = (data || []).map((c: any) => c.id);
    const { data: users } = await supabase.from('users').select('id, name').in('id', ids.length ? ids : ['00000000-0000-0000-0000-000000000000']);
    setProfileReviews(
      (data || [])
        .filter((c: any) => c.pending_profile)
        .map((c: any) => ({ ...c, name: (users || []).find((u: any) => u.id === c.id)?.name || '파트너' }))
    );
  }

  async function handleReviewProfile(connectorId: string, approve: boolean, reason?: string) {
    const expected = profileReviews.find((c) => c.id === connectorId)?.pending_profile ?? null;
    setProcessingId(connectorId);
    try {
      const { data, error } = await supabase.rpc('fn_review_connector_profile', {
        p_connector_id: connectorId,
        p_approve: approve,
        p_reason: reason ?? null,
        p_expected: expected,
      });
      if (error) throw error;
      if (!data?.ok) {
        toast.show('이미 처리됐거나 파트너가 글을 다시 고쳤어요', 'info');
      } else {
        toast.show(approve ? '✓ 소개 글을 승인했습니다' : '소개 글을 반려했습니다', 'success');
        setRejectTarget(null);
        setRejectReason('');
      }
      await fetchProfileReviews();
    } catch (error) {
      console.error('Error reviewing profile:', error);
      toast.show('처리 중 오류가 발생했습니다', 'error');
    } finally {
      setProcessingId(null);
    }
  }

  async function fetchWithdrawals() {
    try {
      const { data, error } = await supabase
        .from('withdrawal_requests')
        .select('*')
        .order('requested_at', { ascending: false });
      if (error) throw error;

      const ids = (data || []).map((w: any) => w.connector_id);
      const { data: users } = await supabase.from('users').select('id, name').in('id', ids.length ? ids : ['00000000-0000-0000-0000-000000000000']);

      // 대기 중인 출금은 파트너의 남은 정산금을 함께 보여준다 (출금 신청 합계가 번 금액을 넘지 않는지 확인용)
      const pendingIds = [...new Set((data || []).filter((w: any) => w.status === 'pending').map((w: any) => w.connector_id))];
      const balances: Record<string, number> = {};
      await Promise.all(pendingIds.map(async (id: any) => {
        const { data: left } = await supabase.rpc('fn_connector_available_payout', { p_connector_id: id });
        balances[id] = Number(left) || 0;
      }));
      const enriched = (data || []).map((w: any) => ({
        ...w,
        connector_name: (users || []).find((u: any) => u.id === w.connector_id)?.name || '파트너',
        remaining_after: balances[w.connector_id],
      }));
      setWithdrawals(enriched);
    } catch (error) {
      console.error('Error fetching withdrawals:', error);
    }
  }

  async function fetchReports() {
    try {
      const { data, error } = await supabase.from('user_reports').select('*').order('created_at', { ascending: false });
      if (error) throw error;
      const ids = [...new Set((data || []).flatMap((r: any) => [r.reporter_id, r.target_id]))];
      const { data: users } = await supabase.from('users').select('id, name, role, suspended_at').in('id', ids.length ? ids : ['00000000-0000-0000-0000-000000000000']);
      const nameOf = (id: string) => {
        const u = (users || []).find((x: any) => x.id === id);
        return u ? `${u.name}${u.role === 'connector' ? ' (파트너)' : ''}` : '알 수 없음';
      };
      setReports((data || []).map((r: any) => ({
        ...r,
        reporter_name: nameOf(r.reporter_id),
        target_name: nameOf(r.target_id),
        target_suspended: !!(users || []).find((x: any) => x.id === r.target_id)?.suspended_at,
        // 같은 사람에 대한 신고 수 (반복 신고 판단용)
        target_report_count: (data || []).filter((x: any) => x.target_id === r.target_id).length,
      })));
    } catch (error) {
      console.error('Error fetching reports:', error);
    }
  }

  async function handleResolveReport(id: string) {
    setProcessingId(id);
    try {
      const { error } = await supabase.from('user_reports').update({ status: 'resolved', resolved_at: new Date().toISOString() }).eq('id', id).eq('status', 'open');
      if (error) throw error;
      toast.show('✓ 확인 완료로 처리했습니다', 'success');
      await fetchReports();
    } catch (error) {
      console.error('Error resolving report:', error);
      toast.show('처리 중 오류가 발생했습니다', 'error');
    } finally {
      setProcessingId(null);
    }
  }

  async function handleSuspend(targetId: string, reason: string) {
    setProcessingId(targetId);
    try {
      const { error } = await supabase.from('users').update({ suspended_at: new Date().toISOString(), suspended_reason: reason }).eq('id', targetId);
      if (error) throw error;
      const closed = await closeOpenMatchesOf(targetId).catch((e) => { console.error('close on suspend error:', e); return 0; });
      toast.show(`✓ 이용을 정지했습니다. 로그인할 수 없고 새 매칭에서 빠져요${closed ? ` (만나기 전 소개 ${closed}건 종료)` : ''}`, 'success');
      setSuspendTarget(null);
      await fetchReports();
    } catch (error) {
      console.error('Error suspending user:', error);
      toast.show('정지 처리 중 오류가 발생했습니다', 'error');
    } finally {
      setProcessingId(null);
    }
  }

  async function handleUnsuspend(targetId: string) {
    setProcessingId(targetId);
    try {
      const { error } = await supabase.from('users').update({ suspended_at: null, suspended_reason: null }).eq('id', targetId);
      if (error) throw error;
      toast.show('정지를 해제했습니다', 'success');
      await fetchReports();
    } catch (error) {
      console.error('Error unsuspending user:', error);
      toast.show('해제 중 오류가 발생했습니다', 'error');
    } finally {
      setProcessingId(null);
    }
  }

  async function fetchRefunds() {
    try {
      const { data, error } = await supabase
        .from('refund_requests')
        .select('*')
        .order('requested_at', { ascending: false });
      if (error) throw error;
      const ids = [...new Set((data || []).map((r: any) => r.hopeful_id))];
      const { data: users } = await supabase.from('users').select('id, name, withdrawn_at').in('id', ids.length ? ids : ['00000000-0000-0000-0000-000000000000']);
      // 대기 중인 요청은 지금 시점 환불 가능 금액을 함께 보여준다
      const enriched = await Promise.all((data || []).map(async (r: any) => ({
        ...r,
        // 탈퇴한 회원은 다시 요청할 수 없으므로 반려하지 않고 지급만 한다
        withdrawn: !!(users || []).find((u: any) => u.id === r.hopeful_id)?.withdrawn_at,
        hopeful_name: (users || []).find((u: any) => u.id === r.hopeful_id)?.name || '회원',
        current: r.status === 'pending' ? await getRefundable(r.hopeful_id) : null,
      })));
      setRefunds(enriched);
    } catch (error) {
      console.error('Error fetching refunds:', error);
    }
  }

  async function handleCompleteRefund(requestId: string, expectedTotal: number) {
    setProcessingId(requestId);
    try {
      // 화면에서 확인한 금액과 처리 시점 금액이 다르면 처리하지 않는다 (그 사이 충전·정산이 있었던 경우)
      const { data, error } = await supabase.rpc('fn_process_refund', { p_request_id: requestId, p_expected_total: expectedTotal });
      if (error || !data) throw error;
      if (!data.ok) {
        toast.show(
          data.reason === 'amount_changed'
            ? `환불 금액이 ${Number(data.total).toLocaleString()}원으로 바뀌었어요. 금액을 다시 확인한 뒤 처리해주세요`
            : '이미 처리된 요청이에요',
          'error'
        );
        await fetchRefunds();
        return;
      }
      toast.show(`✓ ${Number(data.total ?? 0).toLocaleString()}원 환불을 완료 처리했습니다`, 'success');
      await fetchRefunds();
    } catch (error) {
      console.error(error);
      toast.show('환불 처리 중 오류가 발생했습니다', 'error');
    } finally {
      setProcessingId(null);
    }
  }

  async function handleRejectRefund(item: any) {
    if (item.withdrawn) return;
    setProcessingId(item.id);
    try {
      const { data: rejected, error } = await supabase
        .from('refund_requests')
        .update({ status: 'rejected', processed_at: new Date().toISOString() })
        .eq('id', item.id)
        .eq('status', 'pending')
        .select('id');
      if (error) throw error;
      if (!rejected?.length) {
        toast.show('이미 처리된 요청이에요', 'info');
        await fetchRefunds();
        return;
      }
      await createNotification({
        userId: item.hopeful_id,
        type: 'refund_rejected',
        title: '환불 요청이 반려되었습니다',
        body: '자세한 내용은 운영자 채팅으로 문의해주세요',
        route: '/chat',
        routeParams: user ? { with: user.id, name: user.name } : undefined,
      });
      toast.show('환불 요청을 반려했습니다', 'info');
      await fetchRefunds();
    } catch (error) {
      console.error(error);
      toast.show('처리 중 오류가 발생했습니다', 'error');
    } finally {
      setProcessingId(null);
    }
  }

  async function handleApproveConnector(connectorId: string) {
    setProcessingId(connectorId);
    try {
      // 신청 뒤 탈퇴한 사람은 승인하지 않는다 (화면이 오래 켜져 있던 경우)
      const { data: applicant } = await supabase.from('users').select('withdrawn_at').eq('id', connectorId).maybeSingle();
      if (!applicant || applicant.withdrawn_at) {
        toast.show('탈퇴한 신청자예요', 'info');
        await fetchPendingConnectors();
        return;
      }
      const { error: e1 } = await supabase.from('connectors').update({ status: 'approved' }).eq('id', connectorId);
      if (e1) throw e1;
      // 회원으로 소개가 진행 중이면 화면을 바로 바꾸지 않는다 (진행 중인 소개에 답할 수 없게 되므로)
      const cols = 'id, status, settlement_completed';
      const [{ data: m1 }, { data: m2 }] = await Promise.all([
        supabase.from('match_requests').select(cols).eq('hopeful_1_id', connectorId),
        supabase.from('match_requests').select(cols).eq('hopeful_2_id', connectorId),
      ]);
      const memberMatchActive = [...(m1 || []), ...(m2 || [])].some((m: any) => m.status !== 'rejected' && !m.settlement_completed);
      if (!memberMatchActive) {
        const { error: e2 } = await supabase.from('users').update({ role: 'connector' }).eq('id', connectorId);
        if (e2) throw e2;
      }

      await createNotification({
        userId: connectorId,
        type: 'connector_approved',
        title: '매칭 파트너로 승인되었습니다',
        body: memberMatchActive
          ? '진행 중인 소개가 끝나면 마이 › 파트너로 활동하기에서 파트너 화면으로 바꿀 수 있어요'
          : '이제 회원을 받고 매칭을 제안할 수 있어요',
        route: memberMatchActive ? '/profile' : '/home',
      });
      // 파트너는 회사 결혼중개업의 종사자 → 구청 변경신고 필요 (현황 › 종사자 명단에서 확인)
      toast.show('✓ 파트너를 승인했어요. 구청에 종사자 변경신고가 필요해요 (현황 › 종사자 명단)', 'success');
      await fetchPendingConnectors();
    } catch (error) {
      console.error(error);
      toast.show('승인 중 오류가 발생했습니다', 'error');
    } finally {
      setProcessingId(null);
    }
  }

  async function handleRejectConnector(connectorId: string) {
    setProcessingId(connectorId);
    try {
      const { error } = await supabase.from('connectors').update({ status: 'rejected' }).eq('id', connectorId);
      if (error) throw error;

      await createNotification({
        userId: connectorId,
        type: 'connector_rejected',
        title: '매칭 파트너 신청이 반려되었습니다',
        body: '마이 › 매칭 파트너에서 다시 신청할 수 있어요',
        route: '/profile',
      });
      toast.show('매칭 파트너 신청을 반려했습니다', 'info');
      await fetchPendingConnectors();
    } catch (error) {
      console.error(error);
      toast.show('처리 중 오류가 발생했습니다', 'error');
    } finally {
      setProcessingId(null);
    }
  }

  async function handleCompleteWithdrawal(withdrawalId: string) {
    setProcessingId(withdrawalId);
    try {
      const { data: done, error } = await supabase
        .from('withdrawal_requests')
        .update({ status: 'completed', completed_at: new Date().toISOString() })
        .eq('id', withdrawalId)
        .eq('status', 'pending')
        .select('id');
      if (error) throw error;
      if (!done?.length) {
        toast.show('이미 지급 완료된 요청이에요', 'info');
        await fetchWithdrawals();
        return;
      }

      toast.show('✓ 출금 처리를 완료했습니다', 'success');
      await fetchWithdrawals();
    } catch (error) {
      console.error(error);
      toast.show('처리 중 오류가 발생했습니다', 'error');
    } finally {
      setProcessingId(null);
    }
  }

  if (loading) {
    return <SkeletonScreen />;
  }

  const totalPayout = settlements.reduce((sum, s) => sum + Number(s.connector_payout), 0);
  const totalFee = settlements.reduce((sum, s) => sum + Number(s.platform_fee), 0);
  const pendingWithdrawals = withdrawals.filter((w) => w.status === 'pending');
  const completedWithdrawals = withdrawals.filter((w) => w.status === 'completed');
  const pendingRefunds = refunds.filter((r) => r.status === 'pending');
  // 처리 안 한 신고는 오래된 것부터 (24시간 기한)
  const openReports = reports.filter((r) => r.status === 'open').sort((a, b) => a.created_at.localeCompare(b.created_at));

  // 파트너가 준 무료 이용권 현황 (정산 내역이 없어도 보여준다)
  const freeGiftBox = freeGifts.length > 0 ? (
    <View style={styles.freeBox}>
                  <IconText name="gift-outline" style={styles.freeTitle}>파트너가 준 무료 이용권</IconText>
                  {freeGifts.map((g) => (
                    <View key={g.id} style={styles.row}>
                      <Text style={styles.rowLabel}>{g.name}</Text>
                      <Text style={styles.rowValue}>{g.given}명에게 {g.sessions}회 · 사용 {g.used}회</Text>
                    </View>
                  ))}
                  <Text style={styles.freeHint}>무료 이용권으로 성사된 만남은 정산금·수수료가 0원이에요. 한 파트너가 유독 많이 주면 확인해 보세요.</Text>
                </View>
  ) : null;

  // 운영자 전용 화면: 주소를 직접 입력해 들어온 회원·파트너는 홈으로
  if (user && user.role !== 'operator') {
    return <Redirect href="/home" />;
  }

  return (
    <View style={styles.container}>
      <View style={styles.header}>
        <View style={styles.headerRow}>
          <Text style={styles.title}>정산 관리</Text>
          <NotificationBell />
        </View>
      </View>

      <View style={styles.segmentRow}>
        {([
          { key: 'settlements', label: '정산' },
          { key: 'approvals', label: `파트너 승인${pendingConnectors.length + profileReviews.length > 0 ? ` (${pendingConnectors.length + profileReviews.length})` : ''}` },
          { key: 'withdrawals', label: `출금${pendingWithdrawals.length > 0 ? ` (${pendingWithdrawals.length})` : ''}` },
          { key: 'refunds', label: `환불${pendingRefunds.length > 0 ? ` (${pendingRefunds.length})` : ''}` },
          { key: 'reports', label: `신고${openReports.length > 0 ? ` (${openReports.length})` : ''}` },
        ] as { key: Segment; label: string }[]).map((s) => (
          <TouchableOpacity
            key={s.key}
            style={[styles.segmentBtn, segment === s.key && styles.segmentBtnActive]}
            onPress={() => setSegment(s.key)}
          >
            <Text style={[styles.segmentBtnText, segment === s.key && styles.segmentBtnTextActive]}>
              {s.label}
            </Text>
          </TouchableOpacity>
        ))}
      </View>

      {segment === 'settlements' && (
        settlements.length === 0 ? (
          <View style={{ flex: 1 }}>
            {freeGiftBox && <View style={{ paddingHorizontal: 20, paddingTop: 12 }}>{freeGiftBox}</View>}
            <View style={styles.placeholder}>
              <Text style={styles.placeholderText}>정산 내역이 없습니다</Text>
            </View>
          </View>
        ) : (
          <FlatList
            data={settlements}
            keyExtractor={(item) => item.id}
            refreshControl={pullRefresh}
            style={{ flex: 1 }}
            contentContainerStyle={styles.list}
            ListHeaderComponent={
              <View>
              <TouchableOpacity style={styles.exportBtn} onPress={() => setExportOpen(true)} accessibilityLabel="엑셀로 내려받기">
                <IconText name="download-outline" style={styles.exportBtnT}>엑셀로 내려받기</IconText>
                <Text style={styles.exportBtnS}>월별 정산·출금 내역 <Chevron dir="right" size={15} /></Text>
              </TouchableOpacity>
              <View style={styles.summaryRow}>
                <View style={styles.summaryBox}>
                  <Text style={styles.summaryLabel}>파트너 정산 합계</Text>
                  <Text style={styles.summaryValue}>{totalPayout.toLocaleString()}원</Text>
                </View>
                <View style={styles.summaryBox}>
                  <Text style={styles.summaryLabel}>총 플랫폼 수수료</Text>
                  <Text style={styles.summaryValue}>{totalFee.toLocaleString()}원</Text>
                </View>
              </View>
              {freeGiftBox}
              </View>
            }
            renderItem={({ item }) => (
              <View style={styles.card}>
                <View style={styles.cardHeader}>
                  <Text style={styles.cardTitle}>{item.connector_name} ← {item.hopeful_name}{Number(item.amount_per_session) === 0 ? '  · 무료 이용권' : ''}</Text>
                  <Text style={styles.cardDate}>{new Date(item.created_at).toLocaleDateString('ko-KR')}</Text>
                </View>

                <View style={styles.row}>
                  <Text style={styles.rowLabel}>회당 금액</Text>
                  <Text style={styles.rowValue}>{Number(item.amount_per_session).toLocaleString()}원</Text>
                </View>
                <View style={styles.row}>
                  <Text style={styles.rowLabel}>플랫폼 수수료 (20%)</Text>
                  <Text style={styles.rowValue}>{Number(item.platform_fee).toLocaleString()}원</Text>
                </View>
                <View style={styles.row}>
                  <Text style={styles.rowLabel}>파트너 몫 (80%)</Text>
                  <Text style={styles.payoutValue}>{Number(item.connector_payout).toLocaleString()}원</Text>
                </View>

                <View style={styles.paidBadge}>
                  <Text style={styles.paidBadgeText}>
                    ✓ {item.settled_at ? `${new Date(item.settled_at).toLocaleDateString('ko-KR')} 지급` : '지급'}
                  </Text>
                </View>
              </View>
            )}
          />
        )
      )}

      {segment === 'approvals' && (
        pendingConnectors.length === 0 && profileReviews.length === 0 ? (
          <View style={styles.placeholder}>
            <Text style={styles.placeholderText}>심사 대기 중인 신청이 없습니다</Text>
          </View>
        ) : (
          <FlatList
            data={pendingConnectors}
            keyExtractor={(item) => item.id}
            refreshControl={pullRefresh}
            style={{ flex: 1 }}
            contentContainerStyle={styles.list}
            ListHeaderComponent={
              profileReviews.length > 0 ? (
                <View>
                  <Text style={styles.sectionTitle}>소개 글 검수 ({profileReviews.length})</Text>
                  {profileReviews.map((c) => (
                    <View key={`review-${c.id}`} style={styles.card}>
                      <Text style={styles.cardTitle}>{c.name}</Text>
                      {(['career', 'intro'] as const)
                        .map((k) => {
                          const p = c.pending_profile || {};
                          if (!(k in p) && !(k === 'intro' && 'service_description' in p)) return null;
                          // 소개는 예전 '서비스 설명'까지 합쳐서 비교한다
                          const now = k === 'intro' ? partnerIntro(c) : (c[k] || '').trim();
                          const next = k === 'intro' ? partnerIntro({ intro: p.intro ?? c.intro, service_description: p.service_description ?? c.service_description }) : (p[k] || '').trim();
                          if (now === next) return null;
                          return (
                            <View key={k} style={styles.reviewField}>
                              <Text style={styles.reviewLabel}>{k === 'career' ? '경력' : '파트너 소개'}</Text>
                              <Text style={styles.reviewOld} numberOfLines={3}>지금: {now || '(비어 있음)'}</Text>
                              <Text style={styles.reviewNew}>바뀔 글: {next || '(비움)'}</Text>
                              {!!findContact(next) && <IconText name="warning-outline" style={styles.reviewWarn}>{CONTACT_HIT_LABEL[findContact(next)!]}가 들어 있어요. 반려해 주세요</IconText>}
                            </View>
                          );
                        })}
                      <View style={styles.approvalBtnRow}>
                        <TouchableOpacity
                          style={[styles.approveBtn, processingId === c.id && styles.buttonDisabled]}
                          onPress={() => handleReviewProfile(c.id, true)}
                          disabled={processingId !== null}
                          accessibilityLabel={`${c.name} 소개 글 승인`}
                        >
                          <Text style={styles.approveBtnText}>{processingId === c.id ? '처리 중...' : '승인'}</Text>
                        </TouchableOpacity>
                        <TouchableOpacity
                          style={[styles.rejectBtn, processingId === c.id && styles.buttonDisabled]}
                          onPress={() => { setRejectReason(''); setRejectTarget({ id: c.id, name: c.name }); }}
                          disabled={processingId !== null}
                          accessibilityLabel={`${c.name} 소개 글 반려`}
                        >
                          <Text style={styles.rejectBtnText}>반려</Text>
                        </TouchableOpacity>
                      </View>
                    </View>
                  ))}
                  {pendingConnectors.length > 0 && <Text style={styles.sectionTitle}>파트너 신청 ({pendingConnectors.length})</Text>}
                </View>
              ) : null
            }
            renderItem={({ item }) => (
              <View style={styles.card}>
                <View style={styles.cardHeader}>
                  <Text style={styles.cardTitle}>{item.name}</Text>
                  <Text style={styles.cardDate}>{item.phone}</Text>
                </View>
                <View style={styles.row}>
                  <Text style={styles.rowLabel}>회사명</Text>
                  <Text style={styles.rowValue}>{item.business_name}</Text>
                </View>
                <View style={styles.approvalBtnRow}>
                  <TouchableOpacity
                    style={[styles.approveBtn, processingId === item.id && styles.buttonDisabled]}
                    onPress={() => handleApproveConnector(item.id)}
                    disabled={processingId !== null}
                  >
                    <Text style={styles.approveBtnText}>{processingId === item.id ? '처리 중...' : '승인'}</Text>
                  </TouchableOpacity>
                  <TouchableOpacity
                    style={[styles.rejectBtn, processingId === item.id && styles.buttonDisabled]}
                    onPress={async () => {
                      if (await confirm({ title: '파트너 신청을 반려할까요?', confirmText: '반려', destructive: true })) handleRejectConnector(item.id);
                    }}
                    disabled={processingId !== null}
                  >
                    <Text style={styles.rejectBtnText}>반려</Text>
                  </TouchableOpacity>
                </View>
              </View>
            )}
          />
        )
      )}

      {segment === 'withdrawals' && (
        withdrawals.length === 0 ? (
          <View style={styles.placeholder}>
            <Text style={styles.placeholderText}>출금 신청 내역이 없습니다</Text>
          </View>
        ) : (
          <FlatList
            data={[...pendingWithdrawals, ...completedWithdrawals]}
            keyExtractor={(item) => item.id}
            refreshControl={pullRefresh}
            style={{ flex: 1 }}
            contentContainerStyle={styles.list}
            renderItem={({ item }) => (
              <View style={styles.card}>
                <View style={styles.cardHeader}>
                  <Text style={styles.cardTitle}>{item.connector_name}</Text>
                  <Text style={styles.cardDate}>{new Date(item.requested_at).toLocaleDateString('ko-KR')}</Text>
                </View>
                <View style={styles.row}>
                  <Text style={styles.rowLabel}>신청 금액</Text>
                  <Text style={styles.payoutValue}>{Number(item.amount).toLocaleString()}원</Text>
                </View>
                {/* 파트너 위탁 수수료는 원천징수 후 입금 (파트너 약관 제6조) */}
                {(() => {
                  const t = withholding(Number(item.amount));
                  return (
                    <>
                      <View style={styles.row}>
                        <Text style={styles.rowLabel}>{WITHHOLDING_LABEL}</Text>
                        <Text style={styles.rowValue}>소득세 {t.income.toLocaleString()}원 · 지방소득세 {t.local.toLocaleString()}원</Text>
                      </View>
                      <View style={styles.row}>
                        <Text style={styles.rowLabel}>입금할 금액</Text>
                        <Text style={[styles.rowValue, { fontWeight: '700' }]}>{t.net.toLocaleString()}원</Text>
                      </View>
                    </>
                  );
                })()}
                <View style={styles.row}>
                  <Text style={styles.rowLabel}>입금 계좌</Text>
                  <Text style={styles.rowValue}>{item.bank_name} {item.account_number} ({item.account_holder})</Text>
                </View>
                {item.status === 'pending' && item.remaining_after !== undefined && (
                  <View style={styles.row}>
                    <Text style={styles.rowLabel}>신청 후 남은 정산금</Text>
                    <Text style={[styles.rowValue, item.remaining_after < 0 && { color: '#E53935' }]}>
                      {item.remaining_after.toLocaleString()}원{item.remaining_after < 0 ? ' (초과 신청 · 지급 전 확인 필요)' : ''}
                    </Text>
                  </View>
                )}
                {item.status === 'completed' ? (
                  <View style={styles.paidBadge}>
                    <Text style={styles.paidBadgeText}>
                      ✓ {item.completed_at ? new Date(item.completed_at).toLocaleDateString('ko-KR') : ''} 지급 완료
                    </Text>
                  </View>
                ) : (
                  <TouchableOpacity
                    style={[styles.approveBtn, { marginTop: 10 }, processingId === item.id && styles.buttonDisabled]}
                    onPress={async () => {
                      if (await confirm({ title: '지급 완료로 처리할까요?', message: '실제로 입금을 마친 뒤에 처리해주세요. 처리 후에는 되돌릴 수 없습니다.', confirmText: '지급 완료' })) handleCompleteWithdrawal(item.id);
                    }}
                    disabled={processingId !== null}
                  >
                    <Text style={styles.approveBtnText}>{processingId === item.id ? '처리 중...' : '지급 완료 처리'}</Text>
                  </TouchableOpacity>
                )}
              </View>
            )}
          />
        )
      )}

      {segment === 'refunds' && (
        refunds.length === 0 ? (
          <View style={styles.placeholder}>
            <Text style={styles.placeholderText}>환불 요청 내역이 없습니다</Text>
          </View>
        ) : (
          <FlatList
            data={[...pendingRefunds, ...refunds.filter((r) => r.status !== 'pending')]}
            keyExtractor={(item) => item.id}
            refreshControl={pullRefresh}
            style={{ flex: 1 }}
            contentContainerStyle={styles.list}
            renderItem={({ item }) => (
              <View style={styles.card}>
                <View style={styles.cardHeader}>
                  <Text style={styles.cardTitle}>{item.hopeful_name}</Text>
                  <Text style={styles.cardDate}>{new Date(item.requested_at).toLocaleDateString('ko-KR')}</Text>
                </View>
                <View style={styles.row}>
                  <Text style={styles.rowLabel}>{item.status === 'pending' ? '지금 환불할 금액' : '환불 금액'}</Text>
                  <Text style={styles.payoutValue}>
                    {(item.status === 'pending' ? item.current?.total ?? 0 : Number(item.wallet_amount) + Number(item.credit_amount)).toLocaleString()}원
                  </Text>
                </View>
                {item.status === 'pending' && item.current && (
                  <View style={styles.row}>
                    <Text style={styles.rowLabel}>내역</Text>
                    <Text style={styles.rowValue}>
                      충전 잔액 {item.current.wallet.toLocaleString()}원 · 이용권 {item.current.sessions}회 {item.current.credit.toLocaleString()}원
                    </Text>
                  </View>
                )}
                <View style={styles.row}>
                  <Text style={styles.rowLabel}>입금 계좌</Text>
                  <Text style={styles.rowValue}>{item.bank_name} {item.account_number} ({item.account_holder})</Text>
                </View>
                {item.status === 'completed' ? (
                  <View style={styles.paidBadge}>
                    <Text style={styles.paidBadgeText}>✓ {new Date(item.processed_at).toLocaleDateString('ko-KR')} 환불 완료</Text>
                  </View>
                ) : item.status === 'rejected' ? (
                  <Text style={[styles.rowLabel, { marginTop: 10 }]}>반려됨</Text>
                ) : (
                  <View style={styles.approvalBtnRow}>
                    <TouchableOpacity
                      style={[styles.approveBtn, processingId === item.id && styles.buttonDisabled]}
                      onPress={async () => {
                        if (await confirm({
                          title: '환불 완료로 처리할까요?',
                          message: `${(item.current?.total ?? 0).toLocaleString()}원을 입금한 뒤에 처리해주세요. 남은 이용권이 차감되고 되돌릴 수 없습니다.`,
                          confirmText: '환불 완료',
                        })) handleCompleteRefund(item.id, item.current?.total ?? 0);
                      }}
                      disabled={processingId !== null}
                    >
                      <Text style={styles.approveBtnText}>{processingId === item.id ? '처리 중...' : '환불 완료 처리'}</Text>
                    </TouchableOpacity>
                    {item.withdrawn ? (
                      <Text style={[styles.rowLabel, { flex: 1, alignSelf: 'center' }]}>탈퇴한 회원 · 반려 없이 지급해 주세요</Text>
                    ) : (
                    <TouchableOpacity
                      style={[styles.rejectBtn, processingId === item.id && styles.buttonDisabled]}
                      onPress={async () => {
                        if (await confirm({ title: '환불 요청을 반려할까요?', message: '회원에게 반려 알림이 갑니다.', confirmText: '반려', destructive: true })) handleRejectRefund(item);
                      }}
                      disabled={processingId !== null}
                    >
                      <Text style={styles.rejectBtnText}>반려</Text>
                    </TouchableOpacity>
                    )}
                  </View>
                )}
              </View>
            )}
          />
        )
      )}
      {segment === 'reports' && (
        reports.length === 0 ? (
          <View style={styles.placeholder}>
            <Text style={styles.placeholderText}>신고 내역이 없습니다</Text>
          </View>
        ) : (
          <FlatList
            data={[...openReports, ...reports.filter((r) => r.status !== 'open')]}
            keyExtractor={(item) => item.id}
            refreshControl={pullRefresh}
            style={{ flex: 1 }}
            contentContainerStyle={styles.list}
            renderItem={({ item }) => {
              const dl = item.status === 'open' ? reportDeadline(item.created_at) : null;
              return (
              <View style={[styles.card, dl?.level === 'soon' && styles.reportSoon, dl?.level === 'over' && styles.reportOver]}>
                <View style={styles.cardHeader}>
                  <Text style={styles.cardTitle}>{item.reason}</Text>
                  <Text style={styles.cardDate}>{new Date(item.created_at).toLocaleString('ko-KR', { month: 'numeric', day: 'numeric', hour: 'numeric', minute: '2-digit' })}</Text>
                </View>
                {dl && (
                  <Text style={[styles.reportDeadline, dl.level !== 'ok' && styles.reportDeadlineOn]} accessibilityLabel={`처리 기한 ${dl.label}`}>
                    {dl.level === 'over' ? '기한 지남 · ' : dl.level === 'soon' ? '곧 마감 · ' : ''}처리 기한 {dl.label}
                  </Text>
                )}
                <View style={styles.row}>
                  <Text style={styles.rowLabel}>신고 대상</Text>
                  <Text style={styles.rowValue}>{item.target_name}</Text>
                </View>
                <View style={styles.row}>
                  <Text style={styles.rowLabel}>신고한 사람</Text>
                  <Text style={styles.rowValue}>{item.reporter_name}</Text>
                </View>
                <View style={styles.row}>
                  <Text style={styles.rowLabel}>신고한 곳</Text>
                  <Text style={styles.rowValue}>{({ match: '소개팅 상대', chat: '채팅', partner: '파트너 정보' } as Record<string, string>)[item.context] ?? item.context}</Text>
                </View>
                {!!item.detail && <Text style={styles.reportDetail}>{item.detail}</Text>}
                {item.target_report_count > 1 && (
                  <Text style={styles.reportRepeat}>이 사람에 대한 신고 {item.target_report_count}건</Text>
                )}
                <View style={styles.suspendRow}>
                  {item.target_suspended ? (
                    <>
                      <IconText name="ban-outline" style={styles.suspendedText}>이용 정지 중</IconText>
                      <TouchableOpacity onPress={() => handleUnsuspend(item.target_id)} disabled={processingId !== null}>
                        <Text style={styles.unsuspendText}>{processingId === item.target_id ? '처리 중...' : '정지 해제'}</Text>
                      </TouchableOpacity>
                    </>
                  ) : (
                    <TouchableOpacity
                      style={styles.suspendBtn}
                      onPress={() => setSuspendTarget({ id: item.target_id, name: item.target_name, reason: item.reason })}
                      disabled={processingId !== null}
                    >
                      <Text style={styles.suspendBtnText}>{item.target_name} 이용 정지</Text>
                    </TouchableOpacity>
                  )}
                </View>
                {item.status === 'resolved' ? (
                  <View style={styles.paidBadge}>
                    <Text style={styles.paidBadgeText}>✓ {new Date(item.resolved_at).toLocaleDateString('ko-KR')} 확인 완료</Text>
                  </View>
                ) : (
                  <View style={styles.approvalBtnRow}>
                    <TouchableOpacity
                      style={[styles.approveBtn, processingId === item.id && styles.buttonDisabled]}
                      onPress={() => handleResolveReport(item.id)}
                      disabled={processingId !== null}
                    >
                      <Text style={styles.approveBtnText}>{processingId === item.id ? '처리 중...' : '확인 완료'}</Text>
                    </TouchableOpacity>
                  </View>
                )}
              </View>
              );
            }}
          />
        )
      )}

      <BottomSheet visible={rejectTarget !== null} onClose={() => processingId === null && setRejectTarget(null)} title={`${rejectTarget?.name ?? ''} 소개 글 반려`}>
        <Text style={styles.sheetSub}>사유는 파트너에게 그대로 전달돼요. 회원에게는 이전 소개 글이 계속 보여요.</Text>
        <TextInput
          style={styles.reasonInput}
          placeholder="예: '보장' 같은 단정적인 표현은 빼주세요"
          placeholderTextColor="#A9A6AF"
          value={rejectReason}
          onChangeText={setRejectReason}
          multiline
          maxLength={200}
          accessibilityLabel="반려 사유"
        />
        <TouchableOpacity
          style={[styles.approveBtn, { flex: 0 }, (processingId !== null || !rejectReason.trim()) && styles.buttonDisabled]}
          onPress={() => rejectTarget && handleReviewProfile(rejectTarget.id, false, rejectReason.trim())}
          disabled={processingId !== null || !rejectReason.trim()}
        >
          {processingId ? <ActivityIndicator color="#fff" /> : <Text style={styles.approveBtnText}>반려하기</Text>}
        </TouchableOpacity>
      </BottomSheet>

      <BottomSheet visible={suspendTarget !== null} onClose={() => setSuspendTarget(null)} title={`${suspendTarget?.name ?? ''} 이용 정지`}>
        <Text style={styles.sheetText}>정지하면 이 사람은 로그인할 수 없고, 파트너 목록과 새 매칭 후보에서 빠집니다.</Text>
        <Text style={styles.sheetSub}>이미 진행 중인 매칭은 그대로 남으니 필요하면 해당 파트너와 상의해 정리해주세요. 정지는 이 화면에서 언제든 해제할 수 있어요.</Text>
        <Text style={styles.sheetSub}>정지 사유: {suspendTarget?.reason}</Text>
        <TouchableOpacity
          style={[styles.suspendConfirm, processingId !== null && styles.buttonDisabled]}
          onPress={() => suspendTarget && handleSuspend(suspendTarget.id, suspendTarget.reason)}
          disabled={processingId !== null}
        >
          {processingId ? <ActivityIndicator color="#fff" /> : <Text style={styles.suspendConfirmText}>이용 정지</Text>}
        </TouchableOpacity>
      </BottomSheet>
      <ExportSheet visible={exportOpen} onClose={() => setExportOpen(false)} />
    </View>
  );
}

const styles = StyleSheet.create({
  freeBox: { backgroundColor: '#F7F4FF', borderRadius: 12, padding: 14, marginBottom: 12 },
  freeTitle: { fontSize: 14, fontWeight: '700', color: '#322F38', marginBottom: 6 },
  freeHint: { fontSize: 12, color: '#6E6A75', marginTop: 6, lineHeight: 17 },
  sectionTitle: { fontSize: 14, fontWeight: '700', color: '#322F38', marginBottom: 10, marginTop: 4 },
  reviewField: { marginTop: 10 },
  reviewLabel: { fontSize: 12, color: '#6E6A75', marginBottom: 4 },
  reviewOld: { fontSize: 13, color: '#736F7A', lineHeight: 19 },
  reviewNew: { fontSize: 14, color: '#211E27', lineHeight: 20, marginTop: 4 },
  reasonInput: { borderWidth: 1, borderColor: '#E4E1EA', borderRadius: 10, padding: 12, minHeight: 80, fontSize: 14, textAlignVertical: 'top', marginVertical: 12 },
  reviewWarn: { fontSize: 12, color: '#E5484D', fontWeight: '700', marginTop: 6 },
  reportSoon: { borderWidth: 1.5, borderColor: '#F5A524' },
  reportOver: { borderWidth: 1.5, borderColor: '#E5484D' },
  reportDeadline: { fontSize: 12, color: '#6E6A75', marginTop: -2, marginBottom: 8 },
  reportDeadlineOn: { color: '#E5484D', fontWeight: '700' },
  reportRepeat: { fontSize: 12, color: '#E53935', fontWeight: '600', marginTop: 8 },
  suspendRow: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', marginTop: 10 },
  suspendedText: { fontSize: 13, color: '#E53935', fontWeight: '700' },
  unsuspendText: { fontSize: 13, color: '#65626B', textDecorationLine: 'underline', paddingVertical: 6 },
  suspendBtn: { borderWidth: 1, borderColor: '#E53935', borderRadius: 10, paddingVertical: 10, paddingHorizontal: 14, alignSelf: 'flex-start' },
  suspendBtnText: { color: '#E53935', fontSize: 13, fontWeight: '600' },
  sheetText: { fontSize: 14, color: '#322F38', lineHeight: 21, marginBottom: 8 },
  sheetSub: { fontSize: 13, color: '#6E6A75', lineHeight: 19, marginBottom: 8 },
  suspendConfirm: { backgroundColor: '#E53935', borderRadius: 12, paddingVertical: 14, alignItems: 'center', marginTop: 8 },
  suspendConfirmText: { color: '#fff', fontSize: 15, fontWeight: '700' },
  reportDetail: { fontSize: 13, color: '#434049', backgroundColor: '#F7F5FA', borderRadius: 8, padding: 10, marginTop: 8, lineHeight: 19 },
  container: {
    flex: 1,
    backgroundColor: '#fff',
  },
  center: {
    flex: 1,
    justifyContent: 'center',
    alignItems: 'center',
  },
  header: {
    paddingHorizontal: 20,
    paddingTop: 20,
    paddingBottom: 16,
  },
  headerRow: {
    flexDirection: 'row',
    justifyContent: 'space-between',
    alignItems: 'center',
  },
  title: {
    fontSize: 18,
    fontWeight: '700',
    color: '#322F38',
  },
  exportBtn: { flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center', paddingHorizontal: 14, paddingVertical: 12, borderRadius: 12, backgroundColor: '#F8F7FA', marginBottom: 12 },
  exportBtnT: { fontSize: 14, fontWeight: '700', color: '#322F38' },
  exportBtnS: { fontSize: 12, color: '#5B21FF', fontWeight: '600' },
  segmentRow: {
    flexDirection: 'row',
    marginHorizontal: 20,
    marginBottom: 16,
    backgroundColor: '#F5F3F8',
    borderRadius: 10,
    padding: 4,
  },
  segmentBtn: {
    flex: 1,
    paddingVertical: 8,
    borderRadius: 8,
    alignItems: 'center',
  },
  segmentBtnActive: {
    backgroundColor: '#fff',
    shadowColor: '#000',
    shadowOffset: { width: 0, height: 1 },
    shadowOpacity: 0.08,
    shadowRadius: 3,
    elevation: 2,
  },
  segmentBtnText: {
    fontSize: 12,
    fontWeight: '600',
    color: '#736F7A',
  },
  segmentBtnTextActive: {
    color: '#5B21FF',
  },
  placeholder: {
    flex: 1,
    justifyContent: 'center',
    alignItems: 'center',
  },
  placeholderText: {
    fontSize: 14,
    color: '#736F7A',
  },
  list: {
    paddingHorizontal: 20,
    paddingBottom: 20,
  },
  summaryRow: {
    flexDirection: 'row',
    gap: 10,
    marginBottom: 16,
  },
  summaryBox: {
    flex: 1,
    backgroundColor: '#F1ECFF',
    borderRadius: 12,
    paddingVertical: 16,
    alignItems: 'center',
  },
  summaryLabel: {
    fontSize: 11,
    color: '#65626B',
    marginBottom: 6,
  },
  summaryValue: {
    fontSize: 16,
    fontWeight: '800',
    color: '#5B21FF',
  },
  card: {
    backgroundColor: '#F8F6FB',
    borderRadius: 12,
    padding: 16,
    marginBottom: 12,
    borderLeftWidth: 4,
    borderLeftColor: '#5B21FF',
  },
  cardHeader: {
    marginBottom: 12,
  },
  cardTitle: {
    fontSize: 14,
    fontWeight: '700',
    color: '#322F38',
    marginBottom: 4,
  },
  cardDate: {
    fontSize: 11,
    color: '#736F7A',
  },
  row: {
    flexDirection: 'row',
    justifyContent: 'space-between',
    paddingVertical: 6,
  },
  rowLabel: {
    fontSize: 12,
    color: '#65626B',
  },
  rowValue: {
    fontSize: 12,
    fontWeight: '600',
    color: '#322F38',
  },
  payoutValue: {
    fontSize: 13,
    fontWeight: '800',
    color: '#5B21FF',
  },
  paidBadge: {
    backgroundColor: '#F1ECFF',
    borderRadius: 8,
    paddingVertical: 10,
    alignItems: 'center',
    marginTop: 10,
  },
  paidBadgeText: {
    color: '#5B21FF',
    fontWeight: '500',
    fontSize: 12,
  },
  approvalBtnRow: {
    flexDirection: 'row',
    gap: 10,
    marginTop: 10,
  },
  approveBtn: {
    flex: 1,
    backgroundColor: '#5B21FF',
    borderRadius: 8,
    paddingVertical: 10,
    alignItems: 'center',
  },
  approveBtnText: {
    color: '#fff',
    fontSize: 13,
    fontWeight: '600',
  },
  rejectBtn: {
    flex: 1,
    borderWidth: 1,
    borderColor: '#DCD9E2',
    borderRadius: 8,
    paddingVertical: 10,
    alignItems: 'center',
  },
  rejectBtnText: {
    color: '#65626B',
    fontSize: 13,
    fontWeight: '600',
  },
  buttonDisabled: {
    opacity: 0.6,
  },
});
