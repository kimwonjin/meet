import React, { useState, useEffect } from 'react';
import { isPartnerIntroWritten } from '@/lib/partnerIntroState';
import PartnerReportSheet from '@/components/PartnerReport';
import Emoji3D from '@/components/Emoji3D';
import { Icon, IconText, Chevron } from '@/components/Icon';
import CountUp from '@/components/CountUp';
import AsyncStorage from '@react-native-async-storage/async-storage';
import SkeletonScreen from '@/components/Skeleton';
import { usePullRefresh } from '@/hooks/use-pull-refresh';
import {
  View,
  Text,
  ScrollView,
  StyleSheet,
  TouchableOpacity,
  ActivityIndicator,
  TextInput,
} from 'react-native';
import { Redirect, useLocalSearchParams, useRouter } from 'expo-router';
import { useFocusPolling } from '@/hooks/use-focus-polling';
import { useAuth } from '@/contexts/AuthContext';
import { useToast } from '@/contexts/ToastContext';
import { useConfirm } from '@/contexts/ConfirmContext';
import { supabase } from '@/lib/supabase';
import NotificationBell from '@/components/NotificationBell';
import TermsUpdatePrompt from '@/components/TermsUpdatePrompt';
import NoticeBanner from '@/components/NoticeBanner';
import { daysSince, fetchWaitingMembers, PENDING_JOIN_DAYS, WAITING_DAYS, WaitingMember } from '@/lib/waiting';
import { PushPrompt } from '@/components/PushSettings';
import { PauseBanner } from '@/components/PauseSettings';
import { AwayBanner } from '@/components/AwaySettings';
import { FILL_NUDGE_BELOW, profileFill } from '@/lib/profileFill';
import { getPauseState } from '@/lib/pause';
import { createNotification } from '@/lib/notifications';
import { getOrCreateThread, sendMessage } from '@/lib/chat';
import { getMyConnectorCredits } from '@/lib/payments';
import BottomSheet from '@/components/BottomSheet';
import { formatMeetingDate } from '@/lib/format';
import AvailableDatesSheet from '@/components/AvailableDatesSheet';
import { toDateKey } from '@/components/CalendarGrid';
import { autoScheduleMatch, earliestCommonDate } from '@/lib/schedule';
import { MEET_TIP, meetPlaceLine } from '@/lib/meetPlace';
import { NEXT_WISH_MAX, nextWishAvailable, saveNextWish } from '@/lib/nextWish';
import { afterCareDeadline, expireAfterCareIfDue, expireStaleProposalIfDue, formatDeadline, notifyAfterCareResult, proposalDeadline } from '@/lib/afterCare';
import { Avatar } from '@/components/ProfilePhoto';
import MemberProfileView from '@/components/MemberProfileView';
import SafetyActions from '@/components/SafetyActions';
import InviteSheet from '@/components/InviteSheet';
import { isOverdueForMe, isWaitingOnOthers, matchStage, MatchStage, needsMyConsent, needsMyDate, noShowReporter, schedulerOf } from '@/lib/matchStage';
import ReviewSheet from '@/components/ReviewSheet';
import { fetchMyReviewedMatchIds, submitReview } from '@/lib/reviews';

const RESELECT_KEY = 'reselectMarks';
const SKIP_REVIEW_KEY = 'skippedReviews';
const WEEK = ['일', '월', '화', '수', '목', '금', '토'];
// 만남은 날짜만 정하고 정오로 저장한다 → 정오면 시간을 쓰지 않는다 (예전에 시간까지 정한 건은 그대로)
const isDateOnly = (d: Date) => d.getHours() === 12 && d.getMinutes() === 0;
const meetTime = (iso: string) => {
  const d = new Date(iso);
  const h = d.getHours();
  const day = `${d.getMonth() + 1}월 ${d.getDate()}일(${WEEK[d.getDay()]})`;
  return isDateOnly(d) ? day : `${day} ${h < 12 ? '오전' : '오후'} ${h % 12 || 12}시${d.getMinutes() ? ` ${d.getMinutes()}분` : ''}`;
};

// 소개를 거절할 때 고를 수 있는 이유 (선택, 파트너에게만)
const REJECT_REASONS = ['나이가 맞지 않아요', '사는 곳이 멀어요', '사진이 끌리지 않아요', '직업·생활이 맞지 않을 것 같아요', '지금은 만날 여유가 없어요', '기타'];

// 파트너 심사 중인 사람에게 보여 줄 '승인되면 준비할 것'
const PARTNER_PREP: [string, string][] = [
  ['소개 글·경력', '3~5줄, 과장 없이'],
  ['1회 소개 비용', '만남 한 번에 받을 금액'],
  ['정산 계좌', '본인 명의'],
  ['초대할 사람', '지인·모임 떠올려 두기'],
  ['휴대폰 알림', '마이에서 켜기'],
];

// 만남 전 안전 수칙 (다가오는 소개팅 카드에서 펼쳐 본다)
const SAFETY_TIPS = [
  '처음 만남은 사람이 많은 카페·식당에서 낮이나 이른 저녁에',
  '만나는 곳과 시간을 가족이나 친구에게 알려 두기',
  '돈을 빌려 달라거나 투자를 권하면 바로 거절하고 신고하기',
  '불편하면 언제든 자리를 떠도 괜찮아요. 앱에서 신고·차단할 수 있어요',
];

export default function HomeScreen() {
  const { user } = useAuth();
  const router = useRouter();
  const toast = useToast();
  const confirm = useConfirm();
  const [loading, setLoading] = useState(true);
  const [processingId, setProcessingId] = useState<string | null>(null);

  // Connector states
  const [matchingRequests, setMatchingRequests] = useState<any[]>([]);
  const [pendingSignupCount, setPendingSignupCount] = useState(0);

  // Hopeful states
  const [receivedMatches, setReceivedMatches] = useState<any[]>([]);
  const [remainingSessions, setRemainingSessions] = useState<number | null>(null);
  // 진행 중인 소개에 쓰일 이용권 (끝나면 차감되거나 돌아온다)
  const [inUseSessions, setInUseSessions] = useState(0);
  // 회원 홈 시트: 소개 카드 목록(ids), profileOf가 있으면 그 소개의 상대 프로필
  const [matchSheet, setMatchSheet] = useState<{ title: string; ids: string[]; profileOf?: string } | null>(null);
  // 만남 다음 날 안전 확인 (알림의 ?safety=매칭id로 열림) · 상대 신고 시트
  const homeParams = useLocalSearchParams<{ safety?: string }>();
  const [safetyCheck, setSafetyCheck] = useState<any | null>(null);
  const [reportFor, setReportFor] = useState<{ id: string; name: string } | null>(null);
  // 소개 거절 시트 (이유는 선택, 파트너에게만 전달)
  const [rejectTarget, setRejectTarget] = useState<string | null>(null);
  const [rejectReasons, setRejectReasons] = useState<string[]>([]);
  // '다음엔 이런 분이면 좋겠어요' (거절·애프터 때 한 줄, 칸이 있을 때만)
  const [wishOk, setWishOk] = useState(false);
  const [nextWish, setNextWish] = useState('');
  useEffect(() => { if (user?.role === 'hopeful') nextWishAvailable(user.id).then(setWishOk).catch(() => {}); }, [user?.id]);
  const [showSafetyTips, setShowSafetyTips] = useState(false);
  useEffect(() => {
    const id = homeParams.safety;
    if (!id || !receivedMatches.length) return;
    const m = receivedMatches.find((x) => x.id === id);
    router.setParams({ safety: undefined });
    if (m?.partner) setSafetyCheck(m);
  }, [homeParams.safety, receivedMatches]);
  const [freeSessions, setFreeSessions] = useState(0);
  const [partnerNames, setPartnerNames] = useState<Record<string, string>>({});
  // 내 파트너 가입 상태: 승인된 파트너 수 · 신청(대기 포함) 수
  const [myPartners, setMyPartners] = useState<{ approved: number; requested: number; pendingId?: string; pendingDays?: number; approvedId?: string; waitDays?: number; paused?: boolean; joinedDays?: number; introCount?: number }>({ approved: 0, requested: 0 });
  const [approvedMemberCount, setApprovedMemberCount] = useState(0);
  // 파트너 소개(경력·소개 글·비용)를 한 칸이라도 저장했는지 (null = 아직 모름). 안 썼으면 초대장보다 먼저 쓰게 한다
  const [profileWritten, setProfileWritten] = useState<boolean | null>(null);
  const [profileGaps, setProfileGaps] = useState<string[]>([]);
  // 파트너 신청 상태 (회원 화면에서 심사 중 안내)
  const [partnerApp, setPartnerApp] = useState<string | null>(null);
  // 프로필 채우기 도우미: 채운 정도와 다음에 채울 것 하나
  const [profileFillState, setProfileFillState] = useState<ReturnType<typeof profileFill> | null>(null);
  const [showInvite, setShowInvite] = useState(false);
  // 파트너 '일정 전체' 시트 (앞으로 2주 + 완료 처리가 필요한 만남)
  const [scheduleOpen, setScheduleOpen] = useState(false);
  // 파트너 홈 '내 현황': 이번 달 성사 · 출금 가능 금액 · 최근 7일 초대 링크 열람 (null = 아직 모름/준비 전)
  const [settledThisMonth, setSettledThisMonth] = useState(0);
  const [payoutAvailable, setPayoutAvailable] = useState<number | null>(null);
  // 가입 신청한 사람 (최근 3명) · 최근 소식 (알림 3개) · 알림 센터 열기 신호
  const [pendingMembers, setPendingMembers] = useState<{ id: string; name: string }[]>([]);
  // 30일 넘게 소개를 기다리는 내 회원 (이용권 있음)
  const [waitingMembers, setWaitingMembers] = useState<WaitingMember[]>([]);
  // 새 파트너 시작 가이드: 매칭을 제안해 본 적 · 만남이 성사된 적이 있는지 (null = 아직 모름)
  const [startState, setStartState] = useState<{ proposed: boolean; settled: boolean } | null>(null);
  // 시작 가이드 '동맹 파트너 맺기': 맺은 동맹이 있는지, 보낸·받은 신청이 기다리는 중인지
  const [allyState, setAllyState] = useState<{ active: boolean; pending: boolean }>({ active: false, pending: false });
  // 홈 맨 아래 '동맹' 요약: 맺은 동맹 수, 내가 받은 요청 수, 동맹 회원 수 (null = 아직 모름)
  const [allySummary, setAllySummary] = useState<{ partners: number; incoming: number; members: number; faces?: string[][] } | null>(null);
  // 이번 달 성사 → 월간 리포트를 홈에서 바로 연다
  const [showReport, setShowReport] = useState(false);

  // 후기를 남긴 매칭 / 후기 작성 중인 매칭
  const [reviewedMatchIds, setReviewedMatchIds] = useState<string[]>([]);
  const [reviewTarget, setReviewTarget] = useState<{ matchId: string; connectorId: string } | null>(null);
  const [reviewPartnerName, setReviewPartnerName] = useState<string | undefined>(undefined);
  useEffect(() => {
    setReviewPartnerName(undefined);
    if (!reviewTarget) return;
    supabase.from('connectors').select('business_name').eq('id', reviewTarget.connectorId).maybeSingle()
      .then(({ data }) => setReviewPartnerName(data?.business_name || undefined));
  }, [reviewTarget]);
  // 날짜 선택 시트: 승인할 때(approve) 또는 날짜가 겹치지 않아 다시 고를 때(reselect)
  // 승인한 뒤 회원이 파트너에게 보내는 일정 변경·취소 요청
  const [changeTarget, setChangeTarget] = useState<any | null>(null);
  const [changeKind, setChangeKind] = useState<'date' | 'cancel'>('date');
  const [changeNote, setChangeNote] = useState('');
  const [sendingChange, setSendingChange] = useState(false);
  const [datesTarget, setDatesTarget] = useState<{ matchId: string; mode: 'approve' | 'reselect' } | null>(null);

  useEffect(() => {
    if (user) {
      fetchDashboard();
    }
  }, [user]);

  // 열어 둔 소개가 사라지면 (거절·취소) 시트를 닫는다
  useEffect(() => {
    if (matchSheet && !receivedMatches.some((m) => matchSheet.ids.includes(m.id))) setMatchSheet(null);
  }, [receivedMatches]);

  useFocusPolling(() => fetchDashboard(), 60000, !!user);
  const pullRefresh = usePullRefresh(() => fetchDashboard());

  async function fetchDashboard(retried = false) {
    try {
      if (user?.role === 'connector') {
        // 처리 대기 요약: 가입 대기 건수
        const { count: pendingCount } = await supabase
          .from('hopeful_requests')
          .select('*', { count: 'exact', head: true })
          .eq('connector_id', user!.id)
          .eq('status', 'pending');
        setPendingSignupCount(pendingCount || 0);
        const { data: pendRows } = await supabase
          .from('hopeful_requests')
          .select('hopeful_id, created_at')
          .eq('connector_id', user!.id)
          .eq('status', 'pending')
          .order('created_at', { ascending: false })
          .limit(3);
        const pendIds = (pendRows || []).map((r: any) => r.hopeful_id);
        const { data: pendUsers } = pendIds.length ? await supabase.from('users').select('id, name').in('id', pendIds) : { data: [] as any[] };
        setPendingMembers(pendIds.map((id: string) => ({ id, name: (pendUsers || []).find((u: any) => u.id === id)?.name || '회원' })));
        fetchWaitingMembers(user!.id).then(setWaitingMembers).catch(() => {});
        const { count: memberCount } = await supabase
          .from('hopeful_requests')
          .select('*', { count: 'exact', head: true })
          .eq('connector_id', user!.id)
          .eq('status', 'approved');
        setApprovedMemberCount(memberCount || 0);
        supabase.from('connectors').select('*').eq('id', user!.id).maybeSingle().then(({ data }) => {
          setProfileWritten(isPartnerIntroWritten(data));
        });

        // 연결자: 내가 제안한 매칭들 조회
        const { data: matchData } = await supabase
          .from('match_requests')
          .select('*')
          .or(`connector_1_id.eq.${user!.id},connector_2_id.eq.${user!.id}`);

        // 애프터 응답 기한이 지났거나 마무리가 밀린 매칭은 정리하고 다시 불러온다
        // 답이 없어 멈춘 제안(7일)도 함께 정리한다
        const expiredConn = await Promise.all((matchData || []).map(async (m: any) => (await expireStaleProposalIfDue(m)) || expireAfterCareIfDue(m)));
        if (expiredConn.some(Boolean) && !retried) return fetchDashboard(true);

        // 매칭 데이터와 희망자 정보 결합
        const hopefulUserIds = [...new Set((matchData || []).flatMap((m: any) => [m.hopeful_1_id, m.hopeful_2_id]))];
        const { data: matchHopefuls } = await supabase
          .from('users')
          .select('*')
          .in('id', hopefulUserIds);

        const matches = (matchData || []).map((m: any) => {
          const hopeful1 = (matchHopefuls || []).find((h: any) => h.id === m.hopeful_1_id);
          const hopeful2 = (matchHopefuls || []).find((h: any) => h.id === m.hopeful_2_id);
          return {
            id: m.id,
            hopeful_1: hopeful1,
            hopeful_2: hopeful2,
            hopeful_1_approved: m.hopeful_1_approved,
            hopeful_2_approved: m.hopeful_2_approved,
            meeting_status: m.meeting_status,
            after_care_hopeful_1: m.after_care_hopeful_1,
            after_care_hopeful_2: m.after_care_hopeful_2,
            settlement_completed: m.settlement_completed,
            created_at: m.created_at,
            meeting_scheduled_at: m.meeting_scheduled_at,
            status: m.status,
            connector_1_id: m.connector_1_id,
            connector_2_id: m.connector_2_id,
            connector_1_consented: m.connector_1_consented,
            connector_2_consented: m.connector_2_consented,
            proposer_connector_id: m.proposer_connector_id,
            meeting_done_connector_1: m.meeting_done_connector_1,
            meeting_done_connector_2: m.meeting_done_connector_2,
            available_dates_1: m.available_dates_1,
            available_dates_2: m.available_dates_2,
          };
        });

        const settledOnce = (matchData || []).some((m: any) => m.settlement_completed && !m.closed_reason);
        // 내가 제안한 매칭만 센다 (동맹 파트너가 내 회원을 넣어 제안한 건 제외)
        setStartState({
          proposed: (matchData || []).some((m: any) => (m.proposer_connector_id || m.connector_1_id) === user.id),
          settled: settledOnce,
        });
        supabase.from('connector_alliances').select('status, connector_1_id, connector_2_id, requested_by')
          .or(`connector_1_id.eq.${user.id},connector_2_id.eq.${user.id}`)
          .in('status', ['PENDING', 'ACTIVE'])
          .then(async ({ data }) => {
            const rows = data || [];
            const active = rows.filter((a: any) => a.status === 'ACTIVE');
            setAllyState({ active: active.length > 0, pending: rows.some((a: any) => a.status === 'PENDING') });
            const allyIds = active.map((a: any) => (a.connector_1_id === user.id ? a.connector_2_id : a.connector_1_id));
            // 동맹 회원 수: 동맹 관리 카드의 '회원 n명'과 같은 기준 (파트너별 회원 수의 합, 탈퇴 회원 제외)
            const { data: allyReqs } = allyIds.length
              ? await supabase.from('hopeful_requests').select('hopeful_id, connector_id').in('connector_id', allyIds).eq('status', 'approved')
              : { data: [] as any[] };
            const pairs = [...new Set((allyReqs || []).map((r: any) => `${r.connector_id}|${r.hopeful_id}`))];
            const memberIds = [...new Set((allyReqs || []).map((r: any) => r.hopeful_id))];
            const { data: gone } = memberIds.length
              ? await supabase.from('users').select('id').in('id', memberIds).or('withdrawn_at.not.is.null,suspended_at.not.is.null')
              : { data: [] as any[] };
            const goneIds = new Set((gone || []).map((u: any) => u.id));
            const count = pairs.filter((k) => !goneIds.has(k.split('|')[1])).length;
            // 카드에 겹쳐 보여 줄 동맹 회원 얼굴 (사진 있는 회원 먼저, 최대 4명)
            const live = memberIds.filter((id) => !goneIds.has(id)).slice(0, 12);
            const { data: faceRows } = live.length ? await supabase.from('users').select('id, photo_urls').in('id', live) : { data: [] as any[] };
            const faces = ((faceRows || []) as any[]).map((u) => (u.photo_urls || []) as string[]).sort((a, b) => (b.length ? 1 : 0) - (a.length ? 1 : 0)).slice(0, 4);
            setAllySummary({
              partners: active.length,
              incoming: rows.filter((a: any) => a.status === 'PENDING' && a.requested_by !== user.id).length,
              members: count || 0,
              faces,
            });
          });

        // 이번 달 성사된 만남 (노쇼 등으로 정산 없이 끝난 건 제외)
        const monthStart = new Date(); monthStart.setDate(1); monthStart.setHours(0, 0, 0, 0);
        setSettledThisMonth((matchData || []).filter((m: any) =>
          m.settlement_completed && !m.closed_reason && m.settlement_completed_at && new Date(m.settlement_completed_at) >= monthStart
        ).length);
        supabase.rpc('fn_connector_available_payout', { p_connector_id: user!.id }).then(({ data, error }) => setPayoutAvailable(error ? null : Number(data) || 0));

        // 홈에는 진행 중인 매칭만 (완료·거절된 매칭 제외), 최신순
        setMatchingRequests(
          matches
            .filter((m: any) => !m.settlement_completed && m.status !== 'rejected')
            .sort((a: any, b: any) => new Date(b.created_at).getTime() - new Date(a.created_at).getTime())
        );
      } else {
        supabase.from('connectors').select('status').eq('id', user!.id).maybeSingle().then(({ data }) => setPartnerApp((data as any)?.status || null));
        // 프로필이 비어 있으면 파트너가 소개하기 어렵다 → 채울 항목을 알려준다
        let { data: me, error: meErr }: { data: any; error: any } = await supabase.from('users').select('photo_urls, bio, job, height, location, education, religion, smoking, drinking, body_type, job_category').eq('id', user!.id).maybeSingle();
        if (meErr) ({ data: me } = await supabase.from('users').select('photo_urls, bio, job, height, location, education, religion, smoking, drinking, body_type').eq('id', user!.id).maybeSingle());
        const fill = profileFill(me || {}); // 직업 분류는 처음엔 묻지 않는다 (채운 정도·다음에 채울 것에서 뺌)
        setProfileFillState(fill);
        setProfileGaps(fill.missing.filter((k) => ['사진', '자기소개', '직업', '키'].includes(k)));

        // 회원: 받은 매칭 제안 조회
        const { data: reqData } = await supabase
          .from('match_requests')
          .select('*')
          .or(`hopeful_1_id.eq.${user!.id},hopeful_2_id.eq.${user!.id}`)
          .in('status', ['pending', 'approved', 'completed'])
          .order('created_at', { ascending: false });

        const hopefulUserIds = (reqData || []).flatMap((r: any) => [
          r.hopeful_1_id,
          r.hopeful_2_id,
        ]);
        const { data: hopefulUsers } = await supabase
          .from('users')
          .select('*')
          .in('id', hopefulUserIds);

        // 동맹 연결자 회원과의 교차매칭은 상대 연결자가 동의하기 전까지 회원에게 보이지 않는다
        const consentedReqData = (reqData || []).filter(
          (r: any) => r.connector_1_id === r.connector_2_id || (r.connector_1_consented && r.connector_2_consented)
        );

        const matches = consentedReqData.map((r: any) => {
          const isHopeful1 = user!.id === r.hopeful_1_id;
          const partnerId = isHopeful1 ? r.hopeful_2_id : r.hopeful_1_id;
          const partner = (hopefulUsers || []).find((u: any) => u.id === partnerId);

          return {
            id: r.id,
            partner,
            hopeful_1_approved: r.hopeful_1_approved,
            hopeful_2_approved: r.hopeful_2_approved,
            after_care_hopeful_1: r.after_care_hopeful_1,
            after_care_hopeful_2: r.after_care_hopeful_2,
            meeting_status: r.meeting_status,
            meeting_scheduled_at: r.meeting_scheduled_at,
            meeting_completed_at: r.meeting_completed_at,
            closed_reason: r.closed_reason,
            partner_note: r.partner_note,
            available_dates_1: r.available_dates_1,
            available_dates_2: r.available_dates_2,
            settlement_completed: r.settlement_completed,
            isHopeful1,
            created_at: r.created_at,
            consented_at: r.consented_at,
            connector_1_id: r.connector_1_id,
            connector_2_id: r.connector_2_id,
            // 후기 건너뛰기 (add_review_skip.sql 실행 후 다른 기기에서도 유지)
            review_skipped: !!(isHopeful1 ? r.review_skipped_1 : r.review_skipped_2),
            // 만남 후 한 줄 소감 (add_partner_away_and_impression.sql 실행 후)
            impression_available: 'impression_1' in r,
            my_impression: (isHopeful1 ? r.impression_1 : r.impression_2) || '',
          };
        });

        setReceivedMatches(matches);
        setReviewedMatchIds(await fetchMyReviewedMatchIds(user!.id));

        // 두 회원이 모두 승인했고 겹치는 날이 있는데 일정이 비어 있으면 (이전 시도가 실패한 경우) 다시 맞춘다
        const unscheduled = consentedReqData.filter((r: any) =>
          r.status !== 'rejected' && r.hopeful_1_approved && r.hopeful_2_approved && !r.meeting_scheduled_at &&
          earliestCommonDate(r.available_dates_1, r.available_dates_2)
        );
        if (unscheduled.length && !retried) {
          await Promise.all(unscheduled.map((r: any) => autoScheduleMatch(r.id).catch((e) => console.error('autoSchedule retry error:', e))));
          return fetchDashboard(true);
        }

        // 애프터 응답 기한이 지난 매칭은 자동으로 마무리하고 다시 불러온다
        const expired = await Promise.all(consentedReqData.map(async (r: any) => (await expireStaleProposalIfDue(r)) || expireAfterCareIfDue(r)));
        if (expired.some(Boolean) && !retried) return fetchDashboard(true);

        // 지금 가입돼 있는 파트너의 이용권만 센다 (탈퇴했거나 해지한 파트너의 이용권은 쓸 수 없고 환불 대상)
        const { data: myReqs } = await supabase.from('hopeful_requests').select('connector_id').eq('hopeful_id', user!.id).eq('status', 'approved');
        const memberOf = new Set((myReqs || []).map((r: any) => r.connector_id));
        const { data: allCredits } = await getMyConnectorCredits(user!.id);
        const credits = (allCredits || []).filter((c: any) => memberOf.has(c.connectorId));
        setRemainingSessions((credits || []).reduce((sum: number, c: any) => sum + c.available, 0));
        // 회원에게 전달된 소개만 센다 (동맹 파트너 동의 전인 소개는 회원 화면에 아직 보이지 않음)
        setInUseSessions(consentedReqData.filter((r: any) => r.status !== 'rejected' && !r.settlement_completed).length);
        setFreeSessions((credits || []).reduce((sum: number, c: any) => sum + Math.min(c.freeAvailable || 0, c.available), 0));

        // 소개해 준 파트너 이름 (카드에 '○○ 추천')
        const connIds = [...new Set(matches.map((m: any) => (m.isHopeful1 ? m.connector_1_id : m.connector_2_id)).filter(Boolean))];
        if (connIds.length) {
          const { data: conns } = await supabase.from('connectors').select('id, business_name').in('id', connIds);
          setPartnerNames(Object.fromEntries((conns || []).map((c: any) => [c.id, c.business_name || '파트너'])));
        }
        const [{ data: reqs }, pause] = await Promise.all([
          supabase.from('hopeful_requests').select('status, connector_id, created_at').eq('hopeful_id', user!.id),
          getPauseState(user!.id),
        ]);
        setMyPartners({
          approved: (reqs || []).filter((r: any) => r.status === 'approved').length,
          requested: (reqs || []).filter((r: any) => r.status === 'approved' || r.status === 'pending').length,
          // 승인을 기다리는 파트너 (홈에서 바로 채팅으로 물어볼 수 있게)
          pendingId: (reqs || []).find((r: any) => r.status === 'pending')?.connector_id,
          // 가장 오래된 대기 신청이 며칠째인지 (7일이 넘으면 다른 파트너도 안내)
          pendingDays: Math.max(0, ...(reqs || []).filter((r: any) => r.status === 'pending').map((r: any) => daysSince(r.created_at))),
          approvedId: (reqs || []).find((r: any) => r.status === 'approved')?.connector_id,
          paused: !!pause.pausedAt,
          // 새 소개를 기다린 날: 마지막 소개(없으면 가장 최근 승인) 뒤로
          waitDays: daysSince([...matches.map((m: any) => m.created_at), ...(reqs || []).filter((r: any) => r.status === 'approved').map((r: any) => r.created_at)].filter(Boolean).sort().pop()),
          // 기다리는 동안 안내: 처음 파트너에게 승인받은 날부터, 지금까지 받은 소개 수
          joinedDays: daysSince((reqs || []).filter((r: any) => r.status === 'approved').map((r: any) => r.created_at).filter(Boolean).sort()[0]),
          introCount: matches.length,
        });
      }
    } catch (error) {
      console.error('fetchDashboard error:', error);
    } finally {
      setLoading(false);
    }
  }

  function showScheduleResult(result: Awaited<ReturnType<typeof autoScheduleMatch>>) {
    if (result.status === 'scheduled') toast.show(`📅 소개팅 날짜가 정해졌어요 · ${formatMeetingDate(result.at)}`, 'success');
    if (result.status === 'no_overlap') toast.show('상대와 겹치는 날짜가 없어요. 날짜를 다시 골라주세요', 'info');
  }

  async function handleApproveMatch(matchId: string, dates: string[]) {
    if (!user) return;
    setDatesTarget(null);

    setProcessingId(matchId);
    try {
      const match = receivedMatches.find((m) => m.id === matchId);
      const isHopeful1 = match?.isHopeful1;

      const updateData = isHopeful1
        ? { hopeful_1_approved: true, available_dates_1: dates }
        : { hopeful_2_approved: true, available_dates_2: dates };

      // 오래된 화면에서 누른 경우: 이미 거절·취소된 매칭에는 저장하지 않는다
      const { data: saved, error } = await supabase
        .from('match_requests')
        .update(updateData)
        .eq('id', matchId)
        .neq('status', 'rejected')
        .select('id');

      if (error) throw error;
      if (!saved?.length) {
        toast.show('이미 종료된 매칭이에요', 'info');
        setProcessingId(null);
        await fetchDashboard();
        return;
      }

      if (match?.connector_1_id) {
        await createNotification({
          userId: match.connector_1_id,
          type: 'match_approved',
          title: '회원이 매칭에 참여를 승인했습니다',
          body: `${user.name}님이 매칭 참여를 승인했습니다`,
          route: '/matching',
        });
      }
      if (match?.connector_2_id && match.connector_2_id !== match.connector_1_id) {
        await createNotification({
          userId: match.connector_2_id,
          type: 'match_approved',
          title: '회원이 매칭에 참여를 승인했습니다',
          body: `${user.name}님이 매칭 참여를 승인했습니다`,
          route: '/matching',
        });
      }

      toast.show('✓ 매칭을 승인했습니다', 'success');
      // 승인은 이미 저장됐다. 일정 맞추기가 실패해도 승인 실패로 안내하지 않고, 다음 새로고침 때 다시 맞춘다
      try {
        showScheduleResult(await autoScheduleMatch(matchId));
      } catch (e) {
        console.error('autoSchedule error:', e);
      }
      setProcessingId(null);
      await fetchDashboard();
    } catch (error) {
      console.error('Error:', error);
      setProcessingId(null);
      toast.show('승인 중 오류가 발생했습니다', 'error');
    }
  }

  // 날짜를 다시 고른 매칭: 그때 상대가 골라 둔 날짜 (이 기기에만 저장)
  const [reselectMarks, setReselectMarks] = useState<Record<string, string>>({});
  useEffect(() => {
    AsyncStorage.getItem(RESELECT_KEY).then((v) => { try { setReselectMarks(v ? JSON.parse(v) : {}); } catch {} }).catch(() => {});
  }, []);
  function saveReselectMark(matchId: string, otherDates: string) {
    setReselectMarks((prev) => {
      const next = { ...prev, [matchId]: otherDates };
      AsyncStorage.setItem(RESELECT_KEY, JSON.stringify(next)).catch(() => {});
      return next;
    });
  }

  // 후기는 선택이라 홈 할 일에서 건너뛸 수 있다 (이 기기에 기억, 지난 소개 카드에서는 계속 남길 수 있음)
  const [skippedReviews, setSkippedReviews] = useState<string[]>([]);
  useEffect(() => {
    AsyncStorage.getItem(SKIP_REVIEW_KEY).then((v) => { try { setSkippedReviews(v ? JSON.parse(v) : []); } catch {} }).catch(() => {});
  }, []);
  function skipReviews(ids: string[]) {
    setSkippedReviews((prev) => {
      const next = [...new Set([...prev, ...ids])];
      AsyncStorage.setItem(SKIP_REVIEW_KEY, JSON.stringify(next)).catch(() => {});
      return next;
    });
    toast.show('후기는 소개 카드에서 언제든 남길 수 있어요', 'info');
    // 서버에도 남겨 다른 기기에서도 다시 묻지 않는다 (SQL 실행 전이면 조용히 이 기기에만 남는다)
    for (const id of ids) {
      const m = receivedMatches.find((x) => x.id === id);
      if (!m) continue;
      supabase.from('match_requests').update(m.isHopeful1 ? { review_skipped_1: true } : { review_skipped_2: true }).eq('id', id).then(() => {});
    }
  }

  async function handleReselectDates(matchId: string, dates: string[]) {
    if (!user) return;
    setDatesTarget(null);
    setProcessingId(matchId);
    try {
      const match = receivedMatches.find((m) => m.id === matchId);
      const { error } = await supabase
        .from('match_requests')
        .update(match?.isHopeful1 ? { available_dates_1: dates } : { available_dates_2: dates })
        .eq('id', matchId);
      if (error) throw error;
      const result = await autoScheduleMatch(matchId, { reselectBy: user.id });
      if (result.status === 'no_overlap') {
        // 상대가 다시 고를 때까지는 '상대를 기다리는 중'으로 보여준다 (상대 날짜가 바뀌면 다시 내 차례)
        const otherDates = (match?.isHopeful1 ? match?.available_dates_2 : match?.available_dates_1) || [];
        saveReselectMark(matchId, JSON.stringify(otherDates));
        toast.show('아직 겹치는 날짜가 없어요. 상대가 날짜를 고르면 다시 맞춰볼게요', 'info');
      }
      else showScheduleResult(result);
      await fetchDashboard();
    } catch (error) {
      toast.show('날짜를 저장하지 못했습니다', 'error');
    } finally {
      setProcessingId(null);
    }
  }

  async function sendChangeRequest() {
    if (!user || !changeTarget || sendingChange) return;
    const item = changeTarget;
    const connectorId = item.isHopeful1 ? item.connector_1_id : item.connector_2_id;
    setSendingChange(true);
    try {
      const what = changeKind === 'date' ? '일정을 바꾸고 싶어요' : '이번 소개를 취소하고 싶어요';
      const threadId = await getOrCreateThread(user.id, connectorId);
      if (!threadId) throw new Error('no thread');
      const { error } = await sendMessage(threadId, user.id, `[${changeKind === 'date' ? '일정 변경' : '소개 취소'} 요청] ${item.partner?.name || '상대'}님과의 소개 — ${what}${changeNote.trim() ? `\n${changeNote.trim()}` : ''}`);
      if (error) throw error;
      await createNotification({
        userId: connectorId,
        type: 'member_change_request',
        title: changeKind === 'date' ? '회원이 일정 변경을 요청했어요' : '회원이 소개 취소를 요청했어요',
        body: `${user.name || '회원'}님 · ${item.partner?.name || '상대'}님과의 소개`,
        route: '/chat',
        routeParams: { with: user.id, name: user.name },
      }).catch(() => {});
      toast.show('파트너에게 요청을 보냈어요. 채팅으로 답을 드릴 거예요', 'success');
      setChangeTarget(null);
    } catch (e) {
      console.error('change request error:', e);
      toast.show('요청을 보내지 못했어요. 잠시 후 다시 시도해주세요', 'error');
    } finally {
      setSendingChange(false);
    }
  }

  async function handleRejectMatch(matchId: string, reason?: string) {
    setProcessingId(matchId);
    try {
      const match = receivedMatches.find((m) => m.id === matchId);

      const { data: saved, error } = await supabase
        .from('match_requests')
        .update({ status: 'rejected' })
        .eq('id', matchId)
        .neq('status', 'rejected')
        .select('id');

      if (error) throw error;
      if (!saved?.length) {
        toast.show('이미 종료된 매칭이에요', 'info');
        setProcessingId(null);
        await fetchDashboard();
        return;
      }

      // 거절 이유는 파트너만 본다 (SQL 전이면 칸이 없어 알림에만 담긴다)
      if (reason) await supabase.from('match_requests').update({ reject_reason: reason }).eq('id', matchId);
      const reasonText = reason ? ` · 이유: ${reason}` : '';
      if (match?.connector_1_id) {
        await createNotification({
          userId: match.connector_1_id,
          type: 'match_rejected',
          title: '회원이 매칭을 거절했습니다',
          body: `${user?.name}님이 매칭 제안을 거절했습니다${reasonText}`,
          route: '/matching',
        });
      }
      if (match?.connector_2_id && match.connector_2_id !== match.connector_1_id) {
        await createNotification({
          userId: match.connector_2_id,
          type: 'match_rejected',
          title: '회원이 매칭을 거절했습니다',
          body: `${user?.name}님이 매칭 제안을 거절했습니다${reasonText}`,
          route: '/matching',
        });
      }

      // 상대 회원에게는 누가 거절했는지 밝히지 않고 소개가 끝났다는 것만 알린다
      if (match?.partner?.id) {
        await createNotification({
          userId: match.partner.id,
          type: 'match_closed',
          title: '이번 소개는 진행되지 않게 되었어요',
          body: '이용권은 차감되지 않았어요. 파트너가 다른 분을 찾아볼게요',
          route: '/home',
        }).catch(() => {});
      }

      toast.show('✓ 매칭을 거절했습니다', 'success');
      setProcessingId(null);
      await fetchDashboard();
    } catch (error) {
      console.error('Error:', error);
      setProcessingId(null);
      toast.show('거절 중 오류가 발생했습니다', 'error');
    }
  }

  // 만남 후 한 줄 소감 (담당 파트너만 봄). 애프터를 고를 때 함께 저장한다
  const [impressions, setImpressions] = useState<Record<string, string>>({});
  // 남긴 소감 고치기 (애프터를 고른 뒤에도 언제든)
  const [editImpression, setEditImpression] = useState<{ id: string; text: string } | null>(null);
  const [savingImpression, setSavingImpression] = useState(false);
  async function saveImpression(item: any) {
    if (!editImpression || savingImpression) return;
    const text = editImpression.text.trim();
    setSavingImpression(true);
    const { error } = await supabase.from('match_requests').update(item.isHopeful1 ? { impression_1: text || null } : { impression_2: text || null }).eq('id', item.id);
    setSavingImpression(false);
    if (error) { toast.show('저장하지 못했어요. 잠시 후 다시 시도해 주세요', 'error'); return; }
    setReceivedMatches((prev: any[]) => prev.map((m) => (m.id === item.id ? { ...m, my_impression: text } : m)));
    setEditImpression(null);
    toast.show(text ? '✓ 소감을 고쳤어요' : '소감을 지웠어요', 'success');
  }
  async function handleSubmitAfterCare(matchId: string, afterCareType: '신청' | '미신청' | '노쇼신고') {
    if (!user) return;

    setProcessingId(matchId);
    try {
      const match = receivedMatches.find((m) => m.id === matchId);
      const isHopeful1 = match?.isHopeful1;

      const updateData = isHopeful1
        ? { after_care_hopeful_1: afterCareType, after_care_requested_at_1: new Date().toISOString() }
        : { after_care_hopeful_2: afterCareType, after_care_requested_at_2: new Date().toISOString() };

      // 이미 마무리된 매칭이거나 이미 고른 경우에는 다시 저장하지 않는다 (오래된 화면에서 누른 경우)
      const { data: saved, error } = await supabase
        .from('match_requests')
        .update(updateData)
        .eq('id', matchId)
        .eq('settlement_completed', false)
        .is(isHopeful1 ? 'after_care_hopeful_1' : 'after_care_hopeful_2', null)
        .select('id');

      if (error) throw error;
      if (!saved?.length) {
        toast.show('이미 마무리된 매칭이에요', 'info');
        setProcessingId(null);
        await fetchDashboard();
        return;
      }

      toast.show('의사를 전달했어요', 'success');
      if (nextWish.trim()) { await saveNextWish(user.id, nextWish).catch(() => {}); setNextWish(''); }
      const impression = (impressions[matchId] || '').trim();
      if (impression && match?.impression_available) {
        await supabase.from('match_requests').update(isHopeful1 ? { impression_1: impression } : { impression_2: impression }).eq('id', matchId);
      }

      // 상대방이 이미 제출했는지는 화면에 남아있는 예전 상태가 아니라 방금 저장된 실제 DB 값으로 판단해야 한다
      // (두 회원이 서로 다른 기기에서 시차를 두고 제출하면 내 화면의 match는 상대방 제출 사실을 모를 수 있다)
      const { data: freshMatch } = await supabase
        .from('match_requests')
        .select('after_care_hopeful_1, after_care_hopeful_2')
        .eq('id', matchId)
        .single();

      // 노쇼 신고는 바로 끝내지 않고 담당 파트너가 확인한다 (실제로 만난 뒤 비용을 피하려는 신고 방지)
      const noShowPending = freshMatch?.after_care_hopeful_1 === '노쇼신고' || freshMatch?.after_care_hopeful_2 === '노쇼신고';
      if (afterCareType === '노쇼신고') {
        const connectors = [...new Set<string>([match?.connector_1_id, match?.connector_2_id].filter(Boolean))];
        await Promise.all(connectors.map((id) => createNotification({
          userId: id,
          type: 'no_show_reported',
          title: '노쇼 신고를 확인해 주세요',
          body: `${user.name || '회원'}님이 상대가 나오지 않았다고 신고했어요`,
          route: '/matching',
        }).catch(() => {})));
        toast.show('신고를 접수했어요. 파트너가 확인한 뒤 알려드릴게요', 'success');
      } else if (!noShowPending && freshMatch?.after_care_hopeful_1 && freshMatch?.after_care_hopeful_2) {
        const { data: settledNow, error: settleError } = await supabase.rpc('fn_settle_match', { p_match_id: matchId });
        if (settleError) {
          toast.show('마무리 처리 중 문제가 발생했습니다. 파트너에게 문의해주세요', 'error');
        } else {
          toast.show('소개팅 결과가 나왔어요', 'success');
          // 두 회원이 거의 동시에 고르면 둘 다 여기까지 온다. 실제로 마무리한 쪽만 알린다
          if (settledNow) await notifyAfterCareResult(matchId, user.id);
        }
      }

      setProcessingId(null);
      await fetchDashboard();
    } catch (error) {
      console.error('Error:', error);
      setProcessingId(null);
      toast.show('애프터의사 저장 중 오류가 발생했습니다', 'error');
    }
  }

  // 운영자는 홈이 없다 (탭: 정산관리·설정)
  if (user?.role === 'operator') {
    return <Redirect href="/settlements" />;
  }

  if (loading) {
    return <SkeletonScreen />;
  }

  // 연결자 화면
  // 연결자 홈: 매칭의 현재 단계를 한 줄로

  if (user?.role === 'connector') {
    const now = new Date();
    const startOfToday = new Date(now); startOfToday.setHours(0, 0, 0, 0);
    const me = user.id;

    // 지금 할 일: 파트너가 직접 처리해야 하는 것만, 급한 순서로. 건마다 최대 3개를 바로 보여준다
    const pair = (m: any) => `${m.hopeful_1?.name ?? '회원'} ↔ ${m.hopeful_2?.name ?? '회원'}`;
    const focusMatch = (id: string) => () => router.push({ pathname: '/matching', params: { view: 'history', focus: id } });
    const consentList = matchingRequests.filter((m) => needsMyConsent(m, me));
    const scheduleList = matchingRequests.filter((m) => needsMyDate(m, me));
    const finishList = matchingRequests.filter((m) => isOverdueForMe(m, me));
    const noShowList = matchingRequests.filter((m) => noShowReporter(m));
    type TodoItem = { key: string; label: string; action: string; go: () => void };
    type Todo = TodoItem & { name: string; items: TodoItem[]; total: number };
    const goPending = () => router.push({ pathname: '/connectors', params: { tab: 'pending' } });
    const goStageList = (st: MatchStage) => () => router.push({ pathname: '/matching', params: { view: 'history', stage: st } });
    const todos: Todo[] = [
      noShowList.length > 0 && {
        key: 'noshow', name: '노쇼 신고 확인', label: `노쇼 신고 확인 ${noShowList.length}건`, action: '확인하기', go: focusMatch(noShowList[0].id), total: noShowList.length,
        items: noShowList.slice(0, 3).map((m) => ({ key: m.id, label: pair(m), action: '확인', go: focusMatch(m.id) })),
      },
      pendingSignupCount > 0 && {
        key: 'signup', name: '가입 신청', label: `가입 신청 ${pendingSignupCount}건`, action: '승인하기', go: goPending, total: pendingSignupCount,
        items: pendingMembers.map((p) => ({ key: p.id, label: `${p.name}님`, action: '확인', go: goPending })),
      },
      consentList.length > 0 && {
        key: 'consent', name: '동맹 매칭 동의', label: `동맹 매칭 동의 ${consentList.length}건`, action: '확인하기', go: goStageList('consent'), total: consentList.length,
        items: consentList.slice(0, 3).map((m) => ({ key: m.id, label: pair(m), action: '동의 확인', go: focusMatch(m.id) })),
      },
      finishList.length > 0 && {
        key: 'finish', name: '지난 만남 완료 처리', label: `지난 만남 완료 처리 ${finishList.length}건`, action: '처리하기', go: () => router.push({ pathname: '/matching', params: { view: 'history', stage: 'overdue' } }), total: finishList.length,
        items: finishList.slice(0, 3).map((m) => ({ key: m.id, label: pair(m), action: '완료 처리', go: focusMatch(m.id) })),
      },
      scheduleList.length > 0 && {
        key: 'date', name: '만남 날짜 정하기', label: `만남 날짜 정하기 ${scheduleList.length}건`, action: '정하기', go: goStageList('date'), total: scheduleList.length,
        items: scheduleList.slice(0, 3).map((m) => ({ key: m.id, label: pair(m), action: '날짜 정하기', go: focusMatch(m.id) })),
      },
      // 급하진 않지만 놓치기 쉬운 일: 오래 기다린 회원 (이 회원을 골라 둔 채 매칭 제안 화면으로)
      waitingMembers.length > 0 && {
        key: 'waiting', name: '소개를 기다리는 회원', label: `기다리는 회원 ${waitingMembers.length}명`, action: '소개하기',
        go: () => router.push({ pathname: '/matching', params: { pick: waitingMembers[0].id } }), total: waitingMembers.length,
        items: waitingMembers.slice(0, 3).map((w) => ({ key: w.id, label: `${w.name}님 · ${w.days}일째`, action: '소개하기', go: () => router.push({ pathname: '/matching', params: { pick: w.id } }) })),
      },
    ].filter(Boolean) as Todo[];

    // 일정 전체 시트: 오늘부터 2주 안의 확정된 만남 (날짜별)
    const in14 = new Date(startOfToday.getTime() + 15 * 86400000);
    const upcomingAll = matchingRequests
      .filter((m) => m.meeting_scheduled_at && m.meeting_status !== 'completed' && m.status !== 'rejected' && !m.settlement_completed
        && new Date(m.meeting_scheduled_at) >= startOfToday && new Date(m.meeting_scheduled_at) < in14)
      .sort((a, b) => new Date(a.meeting_scheduled_at).getTime() - new Date(b.meeting_scheduled_at).getTime());
    const dayKey = (iso: string) => { const d = new Date(iso); return `${d.getFullYear()}-${d.getMonth()}-${d.getDate()}`; };
    const dayLabel = (iso: string) => {
      const d = new Date(iso); const diff = Math.round((new Date(d.getFullYear(), d.getMonth(), d.getDate()).getTime() - startOfToday.getTime()) / 86400000);
      const md = `${d.getMonth() + 1}/${d.getDate()}(${WEEK[d.getDay()]})`;
      return diff === 0 ? `오늘 · ${md}` : diff === 1 ? `내일 · ${md}` : md;
    };
    const scheduleGroups: { key: string; label: string; items: any[] }[] = [];
    for (const m of upcomingAll) {
      const k = dayKey(m.meeting_scheduled_at);
      const g = scheduleGroups.find((x) => x.key === k);
      if (g) g.items.push(m); else scheduleGroups.push({ key: k, label: dayLabel(m.meeting_scheduled_at), items: [m] });
    }
    const hhmm = (iso: string) => { const d = new Date(iso); return isDateOnly(d) ? '' : `${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`; };
    const isAlly = (m: any) => m.connector_1_id !== m.connector_2_id;

    // 다가오는 만남: 날짜와 상관없이 가까운 3개
    const upcoming = matchingRequests
      .filter((m) => m.meeting_scheduled_at && m.meeting_status !== 'completed' && new Date(m.meeting_scheduled_at) >= startOfToday)
      .sort((a, b) => new Date(a.meeting_scheduled_at).getTime() - new Date(b.meeting_scheduled_at).getTime())
      .slice(0, 3);

    // 기다리는 중: 진행 중인 매칭 가운데 '지금 할 일'에 없는 것 (회원·상대 파트너 차례)
    // 상대가 답해야 다음으로 넘어가는 매칭만 (만남 예정은 '다가오는 만남'에, 내 차례는 '할 일'에 있음)
    const waitingMatches = matchingRequests.filter((m) => isWaitingOnOthers(m, me));

    // 시안 A: 보라 카드에 오늘 할 일 수와 가장 급한 일 하나, 나머지는 한 줄씩
    // 기다리는 회원은 '소개하기' 한 가지 일로 센다 (회원 수만큼 늘리지 않음)
    const todoTotal = todos.reduce((n, t) => n + (t.key === 'waiting' ? 1 : t.total), 0);
    const first = todos[0];
    const firstSub = first
      ? first.key === 'signup'
        ? pendingMembers.length ? `${pendingMembers[0].name}님${first.total > 1 ? ` 외 ${first.total - 1}명` : ''}` : ''
        : first.items[0] ? `${first.items[0].label}${first.total > 1 ? ` 외 ${first.total - 1}건` : ''}` : ''
      : '';
    const manwon = (n: number) => (n >= 10000 ? `${Math.round(n / 1000) / 10}만원` : `${n.toLocaleString()}원`);

    return (
      <ScrollView style={styles.aPage} refreshControl={pullRefresh}>
        <View style={styles.aTop}>
          <Text style={styles.aHi}>{user?.name}님, 안녕하세요</Text>
          <NotificationBell />
        </View>

        {/* 오늘 처리할 일: 보라 카드 (강조는 여기 하나) */}
        <View style={styles.aHero}>
          {first ? (
            <>
              <Text style={styles.aHeroK}>오늘 처리할 일</Text>
              <Text style={styles.aHeroN}>{todoTotal}건</Text>
              <View style={styles.aHeroTask}>
                <View style={{ flex: 1 }}>
                  <Text style={styles.aHeroTaskT}>{first.label}</Text>
                  {!!firstSub && <Text style={styles.aHeroTaskS} numberOfLines={1}>{firstSub}</Text>}
                </View>
                <TouchableOpacity style={styles.aHeroBtn} onPress={first.go} accessibilityLabel={`${first.label} ${first.action}`}>
                  <Text style={styles.aHeroBtnT}>{first.action}</Text>
                </TouchableOpacity>
              </View>
            </>
          ) : (
            <>
              <Text style={styles.aHeroK}>오늘 처리할 일</Text>
              <Text style={styles.aHeroEmpty}>
                {approvedMemberCount < 2 && profileWritten === false ? '먼저 파트너 소개를 써 주세요.\n회원이 보고 가입을 정하는 글이에요' : approvedMemberCount === 0 ? '아직 내 회원이 없어요.\n초대장을 보내 회원을 모아보세요' : approvedMemberCount < 2 ? '매칭하려면 회원이 2명 이상 필요해요' : '처리할 일이 없어요 👍\n새 매칭을 제안해 보세요'}
              </Text>
              {approvedMemberCount < 2 && profileWritten === false ? (
                <TouchableOpacity style={styles.aHeroBtnWide} onPress={() => router.push({ pathname: '/profile', params: { open: 'career' } })} accessibilityLabel="파트너 소개 쓰기">
                  <IconText name="create-outline" style={styles.aHeroBtnT}>파트너 소개 쓰기</IconText>
                </TouchableOpacity>
              ) : approvedMemberCount < 2 ? (
                <TouchableOpacity style={styles.aHeroBtnWide} onPress={() => setShowInvite(true)}>
                  <IconText name="mail-outline" style={styles.aHeroBtnT}>초대장 보내기</IconText>
                </TouchableOpacity>
              ) : (
                <TouchableOpacity style={styles.aHeroBtnWide} onPress={() => router.push({ pathname: '/matching', params: { view: 'active' } })}>
                  <Text style={styles.aHeroBtnT}>매칭 제안하기</Text>
                </TouchableOpacity>
              )}
            </>
          )}
        </View>

        <PushPrompt />
        <AwayBanner />
        <TermsUpdatePrompt />
        <NoticeBanner />

        {/* 나머지 할 일: 한 줄씩 */}
        {todos.length > 1 && (
          <View style={styles.aList}>
            {todos.slice(1).map((t) => (
              <TouchableOpacity key={t.key} style={styles.aRow} onPress={t.go} accessibilityLabel={`${t.label} ${t.action}`}>
                <Text style={styles.aRowT}>{t.name}</Text>
                <Text style={styles.aRowC}>{t.total} <Chevron dir="right" style={styles.aChev} /></Text>
              </TouchableOpacity>
            ))}
          </View>
        )}

        {/* 새 파트너 시작 가이드: 첫 만남이 성사되면 사라진다 */}
        {startState && !startState.settled && (() => {
          const GOAL = 5;
          const steps = [
            { label: '파트너 소개 쓰기', sub: '경력·소개 글·1회 비용', done: profileWritten !== false, go: () => router.push({ pathname: '/profile', params: { open: 'career' } }) },
            { label: `회원 ${GOAL}명 초대하기`, sub: `지금 ${approvedMemberCount}명`, done: approvedMemberCount >= GOAL, go: () => setShowInvite(true) },
            { label: '동맹 파트너 맺기', sub: allyState.pending ? '동맹 신청이 진행 중이에요. 수락되면 완료' : '다른 파트너 회원과도 소개할 수 있어요', done: allyState.active, go: () => router.push({ pathname: '/matching', params: { view: 'ally' } }) },
            { label: '첫 매칭 제안하기', sub: '어울릴 두 사람을 골라 제안해요', done: startState.proposed, go: () => router.push({ pathname: '/matching', params: { view: 'active' } }) },
            { label: '첫 만남 성사', sub: '만남 뒤 두 회원이 애프터를 고르면 완료', done: false, go: () => router.push({ pathname: '/matching', params: { view: 'history' } }) },
          ];
          const current = steps.findIndex((st) => !st.done);
          return (
            <View style={styles.guide} accessibilityLabel="시작 가이드">
              <View style={styles.guideHead}>
                <Text style={styles.guideTitle}>시작 가이드</Text>
                <Text style={styles.guideCount}>{steps.filter((st) => st.done).length}/{steps.length}</Text>
              </View>
              {steps.map((st, i) => (
                <TouchableOpacity key={st.label} style={styles.guideRow} onPress={st.go} disabled={st.done} accessibilityLabel={`시작 가이드 ${st.label}`}>
                  <View style={[styles.guideNum, st.done && styles.guideNumDone, i === current && styles.guideNumNow]}>
                    <Text style={[styles.guideNumT, st.done && styles.guideDoneT, i === current && styles.guideNumNowT]}>{st.done ? '✓' : i + 1}</Text>
                  </View>
                  <View style={{ flex: 1 }}>
                    <Text style={[styles.guideLabel, st.done && styles.guideDoneT, i === current && styles.guideLabelNow]}>{st.label}</Text>
                    {!st.done && <Text style={styles.guideSub}>{st.sub}</Text>}
                  </View>
                  {i === current && <Chevron dir="right" style={styles.aChev} />}
                </TouchableOpacity>
              ))}
            </View>
          );
        })()}

        {/* 구획마다 굵은 회색 띠로 나눈다: 할 일 · 현황 · 만남 · 동맹 */}
        <View style={styles.band} />
        <Text style={styles.aH3}>내 현황</Text>
        <View style={styles.aStats} accessibilityLabel="내 현황">
          <TouchableOpacity style={styles.aStat} onPress={() => router.push('/connectors')} accessibilityLabel={`내 회원 ${approvedMemberCount}명`}>
            <CountUp style={styles.aStatV} value={approvedMemberCount} format={(n) => `${n}명`} />
            <Text style={styles.aStatL}>내 회원</Text>
          </TouchableOpacity>
          <TouchableOpacity style={[styles.aStat, styles.aStatMid]} onPress={() => setShowReport(true)} accessibilityLabel={`이번 달 성사 ${settledThisMonth}건, 월간 리포트 보기`}>
            <CountUp style={styles.aStatV} value={settledThisMonth} format={(n) => `${n}건`} />
            <Text style={styles.aStatL}>이번 달 성사</Text>
          </TouchableOpacity>
          <TouchableOpacity style={styles.aStat} onPress={() => router.push({ pathname: '/profile', params: { open: 'settlements' } })} accessibilityLabel="출금 가능 금액">
            {payoutAvailable === null ? (
              <Text style={styles.aStatV}>-</Text>
            ) : (
              <CountUp style={styles.aStatV} numberOfLines={1} adjustsFontSizeToFit value={payoutAvailable} format={manwon} />
            )}
            <Text style={styles.aStatL}>출금 가능</Text>
          </TouchableOpacity>
        </View>

        {/* 다가오는 만남 (2개) */}
        <View style={styles.band} />
        <View style={styles.aH3Row}>
          <Text style={[styles.aH3, { margin: 0, marginHorizontal: 0, marginTop: 0, marginBottom: 0 }]}>다가오는 만남</Text>
          {(upcomingAll.length > 0 || finishList.length > 0) && (
            <TouchableOpacity onPress={() => setScheduleOpen(true)} accessibilityLabel="일정 전체" hitSlop={8}>
              <Text style={styles.aAct}>일정 전체 <Chevron dir="right" size={15} /></Text>
            </TouchableOpacity>
          )}
        </View>
        {upcoming.length === 0 ? (
          <Text style={styles.aNone}>확정된 만남이 아직 없어요</Text>
        ) : (
          upcoming.slice(0, 2).map((m) => {
            const d = new Date(m.meeting_scheduled_at);
            return (
              <TouchableOpacity key={m.id} style={styles.aMeet} onPress={focusMatch(m.id)} accessibilityLabel={`${pair(m)} 만남 보기`}>
                <View style={styles.aDate}>
                  <Text style={styles.aDateD}>{d.getDate()}</Text>
                  <Text style={styles.aDateW}>{WEEK[d.getDay()]}</Text>
                </View>
                <View style={{ flex: 1 }}>
                  <Text style={styles.aWho}>{pair(m)}</Text>
                  <Text style={styles.aWhen}>{meetTime(m.meeting_scheduled_at)}</Text>
                </View>
              </TouchableOpacity>
            );
          })
        )}

        {/* 답을 기다리는 매칭 (한 줄) */}
        {waitingMatches.length > 0 && (
          <TouchableOpacity style={styles.aWait} onPress={() => router.push({ pathname: '/matching', params: { view: 'history', stage: 'waiting' } })} accessibilityLabel={`답을 기다리는 매칭 ${waitingMatches.length}건 보기`}>
            <Text style={styles.aWaitT}>답을 기다리는 매칭 {waitingMatches.length}건</Text>
            <Text style={styles.aAct}>보기 <Chevron dir="right" size={15} /></Text>
          </TouchableOpacity>
        )}
        {/* 동맹: 소개할 수 있는 회원을 늘리는 곳 (매칭 › 동맹으로 이어짐) */}
        {allySummary && (
          <>
            <View style={styles.band} />
            <Text style={styles.aH3}>동맹</Text>
            {allySummary.partners > 0 ? (
              // 동맹 중: 소개할 수 있는 회원이 얼마나 늘었는지 크게 보여 주고, 바로 보러 가게 한다
              <View style={styles.allyCard}>
                <View style={styles.allyTop}>
                  <View style={{ flex: 1 }}>
                    <Text style={styles.allyKicker}>함께 소개할 수 있는 동맹 회원</Text>
                    <CountUp style={styles.allyBig} value={allySummary.members} format={(n) => `${n}명`} />
                    <Text style={styles.allySub}>동맹 파트너 {allySummary.partners}곳의 회원이에요</Text>
                  </View>
                  {!!allySummary.faces?.length && (
                    <View style={styles.faces}>
                      {allySummary.faces.map((f, i) => (
                        <View key={i} style={[styles.face, { marginLeft: i ? -12 : 0, zIndex: 10 - i }]}><Avatar photoUrls={f} size={36} /></View>
                      ))}
                      {allySummary.members > allySummary.faces.length && (
                        <View style={[styles.face, styles.faceMore, { marginLeft: -12 }]}><Text style={styles.faceMoreT}>+{allySummary.members - allySummary.faces.length}</Text></View>
                      )}
                    </View>
                  )}
                </View>
                <TouchableOpacity style={styles.allyCta} onPress={() => router.push({ pathname: '/connectors', params: { tab: 'ally' } })} accessibilityLabel="동맹 회원 보러 가기">
                  <Text style={styles.allyCtaT}>동맹 회원 보러 가기 <Chevron dir="right" size={16} /></Text>
                </TouchableOpacity>
                <TouchableOpacity style={styles.allyManage} onPress={() => router.push({ pathname: '/matching', params: { view: 'ally' } })} accessibilityLabel="동맹 관리 열기">
                  <Text style={styles.allyManageT}>동맹 관리{allySummary.incoming > 0 ? '' : ' · 다른 파트너 찾기'}</Text>
                  {allySummary.incoming > 0 && <View style={styles.allyBadge}><Text style={styles.allyBadgeT}>새 요청 {allySummary.incoming}</Text></View>}
                  <Chevron dir="right" size={15} style={{ color: '#8F8C95' }} />
                </TouchableOpacity>
              </View>
            ) : (
              // 아직 동맹 없음: 왜 좋은지 한 줄 + 버튼 하나
              <TouchableOpacity style={styles.allyEmpty} onPress={() => router.push({ pathname: '/matching', params: { view: 'ally' } })} accessibilityLabel="동맹 찾기">
                <View style={styles.allyEmptyIcon}><Icon name="people-circle-outline" size={26} color="#5B21FF" /></View>
                <View style={{ flex: 1 }}>
                  <Text style={styles.aWho}>다른 파트너와 동맹을 맺어 보세요</Text>
                  <Text style={styles.aWhen}>소개할 수 있는 회원이 바로 늘어나요</Text>
                </View>
                {allySummary.incoming > 0 ? (
                  <View style={styles.allyBadge}><Text style={styles.allyBadgeT}>새 요청 {allySummary.incoming}</Text></View>
                ) : (
                  <Text style={styles.allyFind}>찾기 <Chevron dir="right" size={15} /></Text>
                )}
              </TouchableOpacity>
            )}
          </>
        )}
        <View style={{ height: 32 }} />
        <InviteSheet visible={showInvite} onClose={() => setShowInvite(false)} partnerName={user.name} />
        <PartnerReportSheet visible={showReport} onClose={() => setShowReport(false)} />
        {/* 일정 전체: 격자 달력 대신 날짜별 세로 목록 (만남 없는 날은 생략) */}
        <BottomSheet push visible={scheduleOpen} onClose={() => setScheduleOpen(false)} title="일정 · 앞으로 2주">
          {finishList.length > 0 && (
            <View style={styles.schGroup}>
              <IconText name="warning-outline" style={[styles.schDay, { color: '#E5484D' }]}>완료 처리 필요</IconText>
              {finishList.map((m) => (
                <TouchableOpacity key={m.id} style={styles.schRow} onPress={() => { setScheduleOpen(false); focusMatch(m.id)(); }} accessibilityLabel={`${pair(m)} 완료 처리`}>
                  <Text style={styles.schTime}>{m.meeting_scheduled_at ? `${new Date(m.meeting_scheduled_at).getMonth() + 1}/${new Date(m.meeting_scheduled_at).getDate()}` : ''}</Text>
                  <Text style={styles.schWho} numberOfLines={1}>{pair(m)}{isAlly(m) ? ' (동맹)' : ''}</Text>
                  <Text style={styles.schAct}>완료 처리 <Chevron dir="right" size={15} /></Text>
                </TouchableOpacity>
              ))}
            </View>
          )}
          {scheduleGroups.length === 0 ? (
            <Text style={styles.aNone}>앞으로 2주 동안 확정된 만남이 없어요</Text>
          ) : scheduleGroups.map((g) => (
            <View key={g.key} style={styles.schGroup}>
              <Text style={styles.schDay}>{g.label}</Text>
              {g.items.map((m) => (
                <TouchableOpacity key={m.id} style={styles.schRow} onPress={() => { setScheduleOpen(false); focusMatch(m.id)(); }} accessibilityLabel={`${pair(m)} 만남 보기`}>
                  {!!hhmm(m.meeting_scheduled_at) && <Text style={styles.schTime}>{hhmm(m.meeting_scheduled_at)}</Text>}
                  <Text style={styles.schWho} numberOfLines={1}>{pair(m)}{isAlly(m) ? ' (동맹)' : ''}</Text>
                  <Chevron dir="right" style={styles.schChev} />
                </TouchableOpacity>
              ))}
            </View>
          ))}
        </BottomSheet>
      </ScrollView>
    );
  }

  // 회원 화면 (시안: 맨 위 보라 카드에 지금 할 일 하나, 나머지는 한 줄씩)
  type Kind = 'answer' | 'after' | 'reselect' | 'review';
  const myView = receivedMatches.map((item) => {
    const myApproved = item.isHopeful1 ? item.hopeful_1_approved : item.hopeful_2_approved;
    const myAfterCare = item.isHopeful1 ? item.after_care_hopeful_1 : item.after_care_hopeful_2;
    const bothApproved = item.hopeful_1_approved && item.hopeful_2_approved;
    const noDateOverlap = !item.meeting_scheduled_at && item.available_dates_1?.length > 0 && item.available_dates_2?.length > 0 &&
      !earliestCommonDate(item.available_dates_1, item.available_dates_2);
    const ended = item.settlement_completed || !!item.closed_reason;
    const kind: Kind | null = ended ? null
      : !myApproved ? 'answer'
      : bothApproved && noDateOverlap && reselectMarks[item.id] !== JSON.stringify((item.isHopeful1 ? item.available_dates_2 : item.available_dates_1) || []) ? 'reselect'
      : item.meeting_status === 'completed' && !myAfterCare ? 'after'
      : null;
    const review = item.meeting_status === 'completed' && !!myAfterCare && !reviewedMatchIds.includes(item.id) && !skippedReviews.includes(item.id) && !item.review_skipped;
    const upcoming = !ended && !kind && !!item.meeting_scheduled_at && item.meeting_status !== 'completed';
    return { item, kind, review, ended, upcoming, waiting: !ended && !kind && !upcoming };
  });
  const KIND: Record<Kind, { title: string; row: string; btn: string }> = {
    answer: { title: '새 소개가 왔어요', row: '새 소개', btn: '프로필 보고 답하기' },
    after: { title: '소개팅 어떠셨나요?', row: '소개팅 어떠셨나요?', btn: '답하기' },
    reselect: { title: '날짜를 다시 골라 주세요', row: '날짜 다시 고르기', btn: '날짜 다시 고르기' },
    review: { title: '파트너 후기를 남겨 주세요', row: '파트너 후기 남기기', btn: '후기 남기기' },
  };
  const ORDER: Kind[] = ['answer', 'after', 'reselect', 'review'];
  // 같은 할 일은 오래 기다린 것부터
  const byKind = (k: Kind) => myView.filter((v) => (k === 'review' ? v.review && !v.kind : v.kind === k)).map((v) => v.item)
    .sort((x, y) => new Date(x.created_at).getTime() - new Date(y.created_at).getTime());
  const tasks = ORDER.map((k) => ({ k, items: byKind(k) })).filter((t) => t.items.length > 0);
  const firstTask = tasks[0];
  const firstItem = firstTask?.items[0];
  const upcomingList = myView.filter((v) => v.upcoming).map((v) => v.item)
    .sort((a, b) => new Date(a.meeting_scheduled_at).getTime() - new Date(b.meeting_scheduled_at).getTime());
  const waitingList = myView.filter((v) => v.waiting && !(v.review)).map((v) => v.item);
  const pastList = myView.filter((v) => v.ended).map((v) => v.item);
  const partnerOf = (item: any) => partnerNames[item.isHopeful1 ? item.connector_1_id : item.connector_2_id];
  const isNew = receivedMatches.length === 0;
  const openTask = (k: Kind, item: any) => {
    if (k === 'answer') return setMatchSheet({ title: '새 소개', ids: [item.id], profileOf: item.id });
    if (k === 'reselect') return setDatesTarget({ matchId: item.id, mode: 'reselect' });
    setMatchSheet({ title: k === 'review' ? '소개 결과' : KIND[k].row, ids: [item.id] });
  };
  const openRow = (k: Kind, items: any[]) =>
    items.length === 1 ? openTask(k, items[0]) : setMatchSheet({ title: `${KIND[k].row} ${items.length}건`, ids: items.map((m) => m.id) });

  // 할 일이 없을 때: 처음 온 회원은 시작 순서대로 안내
  const idle = !firstTask
    ? partnerApp === 'pending'
      ? { title: '파트너 심사 중이에요', sub: '운영자가 신청 내용을 확인하고 있어요.\n승인되면 알림으로 바로 알려드릴게요.' }
    : isNew && profileGaps.length > 0
      ? { title: '프로필을 채워 주세요', sub: '사진과 자기소개가 있으면\n파트너가 소개하기 훨씬 쉬워요.', btn: '프로필 채우기', go: () => router.push({ pathname: '/profile', params: { open: 'profile' } }) }
      : myPartners.requested === 0
        ? { title: '파트너를 찾아보세요', sub: '파트너에게 가입 신청하면\n맞는 분을 소개받을 수 있어요.', btn: '파트너 찾아보기', go: () => router.push('/connectors') }
        : myPartners.approved === 0 && (myPartners.pendingDays || 0) >= PENDING_JOIN_DAYS
          ? { title: '승인이 늦어지고 있어요', sub: `신청한 지 ${myPartners.pendingDays}일이 지났어요.\n다른 파트너에게도 함께 신청할 수 있어요.`, btn: '다른 파트너 둘러보기', go: () => router.push('/connectors') }
        : myPartners.approved === 0
          ? {
              title: '파트너 승인을 기다리고 있어요',
              sub: '승인되면 알림으로 알려드릴게요.\n오래 걸리면 파트너에게 채팅으로 물어보세요.',
              ...(myPartners.pendingId ? { btn: '파트너에게 채팅하기', go: () => router.push({ pathname: '/chat', params: { with: myPartners.pendingId } }) } : {}),
            }
          : remainingSessions === 0
            ? { title: '이용권을 준비해 주세요', sub: '이용권이 있어야 파트너가\n소개를 시작할 수 있어요.', btn: '이용권 구매하기', go: () => router.push('/connectors') }
            : (myPartners.waitDays || 0) >= WAITING_DAYS && myPartners.approvedId && !myPartners.paused
              ? { title: `소개를 기다린 지 ${myPartners.waitDays}일째예요`, sub: '원하는 상대 조건을 조금 넓히거나\n파트너에게 채팅으로 물어보세요.', btn: '파트너에게 채팅하기', go: () => router.push({ pathname: '/chat', params: { with: myPartners.approvedId } }) }
            : profileGaps.length > 0
              ? { title: '지금은 할 일이 없어요', sub: '파트너가 맞는 분을 찾고 있어요.\n프로필을 채우면 더 빨리 소개받을 수 있어요.', btn: '프로필 채우기', go: () => router.push({ pathname: '/profile', params: { open: 'profile' } }) }
              : { title: '지금은 할 일이 없어요', sub: '파트너가 맞는 분을 찾고 있어요.\n새 소개가 오면 알림으로 알려드릴게요.' }
    : null;
  const steps = [
    { label: '프로필 채우기', done: profileGaps.length === 0 },
    { label: '파트너에게 가입 신청', done: myPartners.requested > 0 },
    { label: '이용권 준비하고 소개받기', done: (remainingSessions || 0) > 0 },
  ];
  const sheetItems = matchSheet ? receivedMatches.filter((m) => matchSheet.ids.includes(m.id)) : [];
  const sheetProfile = matchSheet?.profileOf ? receivedMatches.find((m) => m.id === matchSheet.profileOf) : null;

  const renderMatchCard = (item: any) => {
      const myApproved = item.isHopeful1 ? item.hopeful_1_approved : item.hopeful_2_approved;
      const myAfterCare = item.isHopeful1 ? item.after_care_hopeful_1 : item.after_care_hopeful_2;
      const noDateOverlap = !item.meeting_scheduled_at && item.available_dates_1?.length > 0 && item.available_dates_2?.length > 0 &&
        !earliestCommonDate(item.available_dates_1, item.available_dates_2);
      const bothApproved = item.hopeful_1_approved && item.hopeful_2_approved;
      const waitingOtherDates = !!reselectMarks[item.id] && reselectMarks[item.id] === JSON.stringify((item.isHopeful1 ? item.available_dates_2 : item.available_dates_1) || []);

      return (
        <View style={styles.requestCard}>
          <View style={styles.requestHeader}>
            <Text style={styles.requestTitle}>
              {item.closed_reason
                ? '매칭 종료'
                : item.settlement_completed
                  ? '✓ 소개팅 완료'
                  : item.meeting_status === 'completed'
                    ? '소개팅 어떠셨나요?'
                    : item.meeting_scheduled_at
                      ? '소개팅 예정'
                      : '매칭 제안'}
            </Text>
            <Text style={styles.requestDate}>
              {new Date(item.created_at).toLocaleDateString('ko-KR')}
            </Text>
          </View>

          {item.partner && (
            <TouchableOpacity style={styles.partnerInfo} onPress={() => setMatchSheet((cur) => (cur ? { ...cur, profileOf: item.id } : cur))}>
              <Avatar photoUrls={item.partner.photo_urls} size={48} />
              <View style={{ flex: 1 }}>
                <Text style={styles.partnerName}>{item.partner.name}</Text>
                <Text style={styles.partnerDetail}>
                  {[item.partner.age && `${item.partner.age}세`, item.partner.location].filter(Boolean).join(' · ')}
                </Text>
              </View>
              <Text style={styles.partnerProfileLink}>프로필 보기 <Chevron dir="right" size={15} /></Text>
            </TouchableOpacity>
          )}
          {/* 파트너가 제안하며 남긴 한마디 */}
          {!!item.partner_note && (
            <View style={styles.noteBox}>
              <IconText name="chatbubble-outline" style={styles.noteLabel}>파트너 한마디</IconText>
              <Text style={styles.noteText}>{item.partner_note}</Text>
            </View>
          )}

          {/* Timeline */}
          <View style={styles.timeline}>
            {/* 1단계: 매칭 */}
            <View style={styles.timelineStep}>
              <View style={[styles.timelineCircle, styles.timelineComplete]}>
                <Text style={styles.timelineIcon}>✓</Text>
              </View>
              <Text style={styles.timelineLabel}>제안</Text>
            </View>

            <View style={styles.timelineLine} />

            {/* 2단계: 참여 의사 */}
            <View style={styles.timelineStep}>
              <View
                style={[
                  styles.timelineCircle,
                  myApproved ? styles.timelineComplete : styles.timelinePending,
                ]}
              >
                <Text style={styles.timelineIcon}>{myApproved ? '✓' : '•'}</Text>
              </View>
              <Text style={styles.timelineLabel}>참여</Text>
            </View>

            <View style={styles.timelineLine} />

            {/* 3단계: 애프터의사 */}
            <View style={styles.timelineStep}>
              <View
                style={[
                  styles.timelineCircle,
                  !bothApproved
                    ? styles.timelineDisabled
                    : myAfterCare
                      ? styles.timelineComplete
                      : styles.timelinePending,
                ]}
              >
                <Text style={styles.timelineIcon}>
                  {!bothApproved ? '-' : myAfterCare ? '✓' : '•'}
                </Text>
              </View>
              <Text style={styles.timelineLabel}>애프터</Text>
            </View>

            <View style={styles.timelineLine} />

            {/* 4단계: 종료 */}
            <View style={styles.timelineStep}>
              <View
                style={[
                  styles.timelineCircle,
                  !bothApproved
                    ? styles.timelineDisabled
                    : item.settlement_completed
                      ? styles.timelineComplete
                      : styles.timelinePending,
                ]}
              >
                <Text style={styles.timelineIcon}>
                  {!bothApproved ? '-' : item.settlement_completed ? '✓' : '•'}
                </Text>
              </View>
              <Text style={styles.timelineLabel}>종료</Text>
            </View>
          </View>

          {/* 2단계: 참여 의사 버튼 */}
          {!myApproved && (
            <View style={styles.requestActions}>
              <TouchableOpacity
                style={[styles.approveBtn, processingId === item.id && styles.buttonDisabled]}
                onPress={() => { setMatchSheet(null); setDatesTarget({ matchId: item.id, mode: 'approve' }); }}
                disabled={processingId !== null}
              >
                <Text style={styles.approveBtnText}>
                  {processingId === item.id ? '처리 중...' : '승인'}
                </Text>
              </TouchableOpacity>
              <TouchableOpacity
                style={[styles.rejectBtn, processingId === item.id && styles.buttonDisabled]}
                onPress={async () => {
                  setRejectReasons([]); setNextWish(''); setRejectTarget(item.id);
                }}
                disabled={processingId !== null}
              >
                <Text style={styles.rejectBtnText}>
                  {processingId === item.id ? '처리 중...' : '거절'}
                </Text>
              </TouchableOpacity>
            </View>
          )}

          {/* 참여 의사 대기 */}
          {myApproved && !bothApproved && (
            <View style={styles.waitingMessage}>
              <Text style={styles.waitingText}>상대의 답을 기다리는 중이에요.</Text>
              {/* 언제까지 기다리는지와 이용권 걱정을 덜어 준다 */}
              <Text style={styles.waitingSub}>
                {formatDeadline(proposalDeadline({ ...item, connector_1_consented: true, connector_2_consented: true }))}까지 답이 없으면 자동으로 종료돼요 · 이용권은 차감되지 않아요
              </Text>
            </View>
          )}

          {/* 날짜가 겹치지 않음: 내가 이미 다시 골랐고 상대가 아직이면 기다림 */}
          {bothApproved && noDateOverlap && waitingOtherDates && (
            <View style={styles.waitingMessage}>
              <Text style={styles.waitingText}>날짜를 다시 골랐어요. 상대가 고르면 겹치는 날로 정해드릴게요.</Text>
            </View>
          )}

          {/* 날짜가 겹치지 않음: 다시 고르기 */}
          {bothApproved && noDateOverlap && !waitingOtherDates && (
            <View style={styles.afterCareSection}>
              <Text style={styles.afterCareLabel}>상대와 가능한 날짜가 겹치지 않아요</Text>
              <TouchableOpacity
                style={[styles.findPartnerBtn, { marginTop: 10, alignSelf: 'stretch', alignItems: 'center' }, processingId === item.id && styles.buttonDisabled]}
                onPress={() => { setMatchSheet(null); setDatesTarget({ matchId: item.id, mode: 'reselect' }); }}
                disabled={processingId !== null}
              >
                <Text style={styles.findPartnerBtnText}>날짜 다시 고르기</Text>
              </TouchableOpacity>
            </View>
          )}

          {/* 3단계: 소개팅 진행 대기 */}
          {bothApproved && !noDateOverlap && item.meeting_status !== 'completed' && !item.after_care_hopeful_1 && !item.after_care_hopeful_2 && (
            item.meeting_scheduled_at ? (
              // 연락처는 화면에 보여주지 않고 담당 파트너와의 채팅으로만 전달된다
              <View style={styles.meetingBox}>
                <IconText name="calendar-outline" style={styles.meetingDate}>{formatMeetingDate(item.meeting_scheduled_at)}</IconText>
                <Text style={styles.meetingHint}>상대 연락처를 채팅으로 보내드렸어요. 시간과 장소는 서로 연락해 정해주세요.</Text>
                {(() => {
                  const place = meetPlaceLine(user as any, item.partner || {});
                  return place ? <Text style={styles.meetingPlace}>{place}{'\n'}<Text style={styles.meetingPlaceSub}>{MEET_TIP}</Text></Text> : null;
                })()}
                {/* 안전 수칙은 접어 두고 필요할 때 펼친다 */}
                <TouchableOpacity onPress={() => setShowSafetyTips(!showSafetyTips)} accessibilityLabel={showSafetyTips ? '안전하게 만나는 법 접기' : '안전하게 만나는 법 보기'} style={styles.tipsToggle}>
                  <IconText name="shield-checkmark-outline" style={styles.tipsToggleText}>안전하게 만나는 법 <Chevron dir={showSafetyTips ? 'up' : 'down'} size={16} /></IconText>
                </TouchableOpacity>
                {showSafetyTips && (
                  <View style={styles.tipsBox}>
                    {SAFETY_TIPS.map((t) => <Text key={t} style={styles.tipsLine}>· {t}</Text>)}
                  </View>
                )}
                <TouchableOpacity
                  style={styles.openChatBtn}
                  // 연락처가 온 담당 파트너와의 대화방을 바로 연다
                  onPress={() => { setMatchSheet(null); router.push({ pathname: '/chat', params: { with: item.isHopeful1 ? item.connector_1_id : item.connector_2_id } }); }}
                >
                  <Text style={styles.openChatBtnText}>채팅 확인하기</Text>
                </TouchableOpacity>
              </View>
            ) : (
              <View style={styles.waitingMessage}>
                <Text style={styles.waitingText}>
                  파트너가 소개팅 날짜를 정하는 중입니다
                </Text>
              </View>
            )
          )}

          {/* 승인한 뒤에도 만남 전까지는 파트너에게 일정 변경·취소를 요청할 수 있다 */}
          {myApproved && item.meeting_status !== 'completed' && !item.settlement_completed && (
            <TouchableOpacity
              style={styles.changeLink}
              onPress={() => { setMatchSheet(null); setChangeKind('date'); setChangeNote(''); setChangeTarget(item); }}
              accessibilityLabel="일정 변경·취소 요청"
            >
              <Text style={styles.changeLinkText}>일정 변경·취소 요청</Text>
            </TouchableOpacity>
          )}

          {/* 3단계: 애프터의사 버튼 (소개팅 완료 후, 본인이 아직 선택 안 함) */}
          {item.meeting_status === 'completed' && !item.settlement_completed &&
          ((item.isHopeful1 && !item.after_care_hopeful_1) ||
            (!item.isHopeful1 && !item.after_care_hopeful_2)) && (
            <View style={styles.afterCareSection}>
              <Text style={styles.afterCareLabel}>두 분 모두 고른 뒤에 결과를 알려드려요</Text>
              {!!item.meeting_completed_at && (
                <Text style={styles.afterCareDeadline}>
                  {formatDeadline(afterCareDeadline(item.meeting_completed_at))}까지 고르지 않으면 '이번이 마지막이에요'로 처리돼요
                </Text>
              )}
              {item.impression_available && (
                <TextInput
                  style={styles.impressionInput}
                  placeholder="파트너에게만 전할 한 줄 소감 (선택)"
                  placeholderTextColor="#BAB7C0"
                  value={impressions[item.id] || ''}
                  onChangeText={(t) => setImpressions((p) => ({ ...p, [item.id]: t.slice(0, 100) }))}
                  maxLength={100}
                  accessibilityLabel="한 줄 소감"
                />
              )}
              {wishOk && (
                <TextInput
                  style={styles.impressionInput}
                  placeholder="다음엔 이런 분이면 좋겠어요 (선택)"
                  placeholderTextColor="#BAB7C0"
                  value={nextWish}
                  onChangeText={(t) => setNextWish(t.slice(0, NEXT_WISH_MAX))}
                  accessibilityLabel="다음엔 이런 분이면 좋겠어요 (애프터)"
                />
              )}
              <View style={styles.afterCareButtons}>
                <TouchableOpacity
                  style={[styles.afterCareBtn, styles.afterCarePrimary, processingId === item.id && styles.buttonDisabled]}
                  onPress={() => handleSubmitAfterCare(item.id, '신청')}
                  disabled={processingId !== null}
                >
                  <Text style={styles.afterCareBtnText}>
                    {processingId === item.id ? '처리 중...' : '또 만나고 싶어요'}
                  </Text>
                </TouchableOpacity>
                <TouchableOpacity
                  style={[styles.afterCareBtn, processingId === item.id && styles.buttonDisabled]}
                  onPress={() => handleSubmitAfterCare(item.id, '미신청')}
                  disabled={processingId !== null}
                >
                  <Text style={styles.afterCareBtnText}>
                    {processingId === item.id ? '처리 중...' : '이번이 마지막이에요'}
                  </Text>
                </TouchableOpacity>
                <TouchableOpacity
                  style={[styles.afterCareBtn, styles.afterCareDanger, processingId === item.id && styles.buttonDisabled]}
                  onPress={async () => {
                    if (await confirm({ title: '노쇼로 신고할까요?', message: '상대가 약속 장소에 나오지 않은 경우에만 신고해주세요. 파트너가 확인하면 정산 없이 종료되고 이용권은 차감되지 않아요.', confirmText: '신고', destructive: true })) handleSubmitAfterCare(item.id, '노쇼신고');
                  }}
                  disabled={processingId !== null}
                >
                  <Text style={styles.afterCareBtnText}>
                    {processingId === item.id ? '처리 중...' : '상대가 안 나왔어요'}
                  </Text>
                </TouchableOpacity>
              </View>
              {item.partner && (
                <TouchableOpacity style={styles.changeLink} onPress={() => { setMatchSheet(null); setReportFor({ id: item.partner.id, name: item.partner.name }); }} accessibilityLabel="만남 중 불편한 일 알려 주기">
                  <Text style={styles.changeLinkText}>만남 중 불편한 일이 있었나요? 알려 주기</Text>
                </TouchableOpacity>
              )}
            </View>
          )}

          {/* 애프터의사 완료 메시지 (본인이 이미 선택했을 때) */}
          {item.meeting_status === 'completed' &&
          (item.settlement_completed || (item.isHopeful1 && item.after_care_hopeful_1) || (!item.isHopeful1 && item.after_care_hopeful_2)) && (
            <View style={styles.waitingMessage}>
              <Text style={styles.waitingText}>
                {item.settlement_completed
                  ? item.closed_reason === 'no_show'
                    ? (item.isHopeful1 ? item.after_care_hopeful_1 : item.after_care_hopeful_2) === '노쇼신고'
                      ? '노쇼 신고가 접수되어 매칭이 종료되었어요. 이용권은 차감되지 않았어요.'
                      : '매칭이 종료되었어요. 이용권은 차감되지 않았어요.'
                    : item.after_care_hopeful_1 === '신청' && item.after_care_hopeful_2 === '신청'
                      ? '상대도 다시 만나고 싶어해요! 채팅에서 받은 연락처로 다시 연락해보세요.'
                      : '이번 만남은 여기서 마무리되었어요. 좋은 인연을 계속 응원할게요.'
                  : (item.isHopeful1 ? item.after_care_hopeful_1 : item.after_care_hopeful_2) === '노쇼신고'
                    ? '신고를 접수했어요. 파트너가 확인한 뒤 알려드릴게요.'
                  : item.after_care_hopeful_1 === '노쇼신고' || item.after_care_hopeful_2 === '노쇼신고'
                    ? '✓ 의사를 전달했어요. 파트너가 만남 결과를 확인하고 있어요.'
                  : item.after_care_hopeful_1 && item.after_care_hopeful_2
                    ? '두 분 모두 골랐어요. 결과를 정리하고 있으니 잠시 후 다시 확인해주세요.'
                    : `✓ 의사를 전달했어요. 상대방도 고르면 결과를 알려드릴게요.${item.meeting_completed_at ? ` (늦어도 ${formatDeadline(afterCareDeadline(item.meeting_completed_at))})` : ''}`}
              </Text>
            </View>
          )}

          {/* 한 줄 소감: 애프터를 고른 뒤에도 남기거나 고칠 수 있다 (담당 파트너만 봄) */}
          {item.meeting_status === 'completed' && !!myAfterCare && myAfterCare !== '노쇼신고' && item.impression_available && (
            editImpression && editImpression.id === item.id ? (
              <View style={styles.impEditBox}>
                <TextInput
                  style={styles.impressionInput}
                  value={editImpression.text}
                  onChangeText={(t) => setEditImpression({ id: item.id, text: t.slice(0, 100) })}
                  placeholder="파트너에게만 전할 한 줄 소감"
                  placeholderTextColor="#BAB7C0"
                  maxLength={100}
                  autoFocus
                  accessibilityLabel="한 줄 소감 고치기"
                />
                <View style={styles.impEditBtns}>
                  <TouchableOpacity onPress={() => setEditImpression(null)} disabled={savingImpression} accessibilityLabel="소감 고치기 취소" hitSlop={8}>
                    <Text style={styles.impCancel}>취소</Text>
                  </TouchableOpacity>
                  <TouchableOpacity style={styles.impSave} onPress={() => saveImpression(item)} disabled={savingImpression} accessibilityLabel="소감 저장">
                    {savingImpression ? <ActivityIndicator color="#fff" size="small" /> : <Text style={styles.impSaveT}>저장</Text>}
                  </TouchableOpacity>
                </View>
              </View>
            ) : (
              <TouchableOpacity style={styles.impRow} onPress={() => setEditImpression({ id: item.id, text: item.my_impression || '' })} accessibilityLabel={item.my_impression ? '소감 고치기' : '소감 남기기'}>
                <Text style={styles.impText} numberOfLines={2}>{item.my_impression ? `파트너에게 남긴 소감: ${item.my_impression}` : '파트너에게 한 줄 소감 남기기 (선택)'}</Text>
                <Text style={styles.impAct}>{item.my_impression ? '고치기' : '남기기'}</Text>
              </TouchableOpacity>
            )
          )}

          {/* 파트너 후기: 내 애프터 의사를 낸 뒤 한 번 남길 수 있다 */}
          {item.meeting_status === 'completed' && !!myAfterCare && (
            reviewedMatchIds.includes(item.id) ? (
              <Text style={styles.reviewDoneText}>✓ 파트너 후기를 남겼어요</Text>
            ) : (
              <TouchableOpacity
                style={styles.reviewBtn}
                onPress={() => { setMatchSheet(null); setReviewTarget({ matchId: item.id, connectorId: item.isHopeful1 ? item.connector_1_id : item.connector_2_id }); }}
              >
                <Text style={styles.reviewBtnText}>파트너 후기 남기기</Text>
              </TouchableOpacity>
            )
          )}
        </View>
      );
  };

  return (
    <ScrollView style={styles.aPage} refreshControl={pullRefresh}>
      <View style={styles.aTop}>
        <Text style={styles.aHi}>{user?.name}님, {isNew && profileGaps.length > 0 ? <>반가워요<Emoji3D name="wave" size={22} /></> : '안녕하세요'}</Text>
        <NotificationBell />
      </View>

      <PauseBanner />

      {/* 지금 할 일: 보라 카드 (강조는 여기 하나) */}
      <View style={styles.aHero}>
        {isNew && idle?.btn && profileGaps.length > 0 && <Text style={styles.mBadge}>시작하기</Text>}
        <Text style={styles.aHeroK}>지금 할 일</Text>
        {firstTask?.k === 'review' && (
          <TouchableOpacity
            style={styles.heroSkip}
            onPress={() => skipReviews(firstTask.items.map((m: any) => m.id))}
            accessibilityLabel="후기 건너뛰기"
            hitSlop={{ top: 10, bottom: 10, left: 10, right: 10 }}
          >
            <Text style={styles.heroSkipT}>✕</Text>
          </TouchableOpacity>
        )}
        {firstTask ? (
          <>
            <Text style={styles.mHeroT}>{KIND[firstTask.k].title}</Text>
            {firstTask.k === 'answer' && firstItem.partner ? (
              <View style={styles.aHeroTask}>
                <Avatar photoUrls={firstItem.partner.photo_urls} size={52} />
                <View style={{ flex: 1 }}>
                  <Text style={styles.aHeroTaskT} numberOfLines={1}>
                    {firstItem.partner.name}님{firstItem.partner.age ? ` · ${firstItem.partner.age}세` : ''}
                  </Text>
                  <Text style={styles.aHeroTaskS} numberOfLines={1}>
                    {[firstItem.partner.job, firstItem.partner.location, partnerOf(firstItem) && `${partnerOf(firstItem)} 추천`].filter(Boolean).join(' · ')}
                  </Text>
                </View>
              </View>
            ) : (
              <Text style={styles.mHeroSub} numberOfLines={2}>
                {firstTask.k === 'review'
                  ? `${partnerOf(firstItem) ? `${partnerOf(firstItem)} 파트너` : '파트너'}가 ${firstItem.partner?.name ? `${firstItem.partner.name}님을 ` : ''}소개해 줬어요`
                  : firstItem.partner?.name ? `${firstItem.partner.name}님과의 소개` : ''}{firstTask.items.length > 1 ? ` 외 ${firstTask.items.length - 1}건` : ''}
              </Text>
            )}
            <TouchableOpacity
              style={[styles.aHeroBtnWide, { marginTop: 14 }, processingId !== null && { opacity: 0.7 }]}
              onPress={() => openTask(firstTask.k, firstItem)}
              disabled={processingId !== null}
              accessibilityLabel={KIND[firstTask.k].btn}
            >
              {/* 승인·의사 저장을 처리하는 동안은 다시 누르지 못하게 하고 진행 중임을 보여준다 */}
              {processingId !== null ? <ActivityIndicator color="#5B21FF" /> : <Text style={styles.mHeroBtnT}>{KIND[firstTask.k].btn}</Text>}
            </TouchableOpacity>
          </>
        ) : idle && (
          <>
            <Text style={styles.mHeroT}>{idle.title}</Text>
            <Text style={styles.mHeroSub}>{idle.sub}</Text>
            {/* 소개를 기다리는 동안: 서비스가 움직이고 있다는 걸 숫자로 */}
            {myPartners.approved > 0 && (idle.title === '지금은 할 일이 없어요' || idle.title.startsWith('소개를 기다린 지')) && (
              <View style={styles.waitStats}>
                <View style={styles.waitStat}>
                  <Text style={styles.waitStatV}>{(myPartners.joinedDays || 0) + 1}일째</Text>
                  <Text style={styles.waitStatL}>함께한 지</Text>
                </View>
                <View style={styles.waitStatDiv} />
                <View style={styles.waitStat}>
                  <Text style={styles.waitStatV}>{myPartners.introCount || 0}번</Text>
                  <Text style={styles.waitStatL}>지금까지 소개</Text>
                </View>
                <View style={styles.waitStatDiv} />
                <View style={styles.waitStat}>
                  <Text style={styles.waitStatV}>{myPartners.approved}명</Text>
                  <Text style={styles.waitStatL}>내 파트너</Text>
                </View>
              </View>
            )}
            {idle.btn && (
              <TouchableOpacity style={[styles.aHeroBtnWide, { marginTop: 16 }]} onPress={idle.go} accessibilityLabel={idle.btn}>
                <Text style={styles.mHeroBtnT}>{idle.btn}</Text>
              </TouchableOpacity>
            )}
          </>
        )}
      </View>

      <PushPrompt />
        <TermsUpdatePrompt />
        <NoticeBanner />

      {/* 파트너 심사 중: 승인되면 바로 시작할 수 있게 미리 준비할 것 */}
      {partnerApp === 'pending' && (
        <View style={styles.prepBox} accessibilityLabel="파트너 승인 전 준비할 것">
          {!!firstTask && <IconText name="hourglass-outline" style={styles.prepHead}>파트너 심사 중이에요</IconText>}
          <Text style={styles.prepTitle}>승인 전에 준비해 두세요</Text>
          {PARTNER_PREP.map(([t, d], i) => (
            <View key={t} style={styles.prepRow}>
              <Text style={styles.prepNo}>{i + 1}</Text>
              <Text style={styles.prepT} numberOfLines={1}>{t} <Text style={styles.prepD}>· {d}</Text></Text>
            </View>
          ))}
        </View>
      )}

      {/* 나머지 할 일: 한 줄씩 (첫 할 일의 남은 건도 포함) */}
      {firstTask && (tasks.length > 1 || firstTask.items.length > 1) && (
        <View style={styles.aList}>
          {tasks.map((t, i) => {
            const rest = i === 0 ? t.items.slice(1) : t.items;
            if (rest.length === 0) return null;
            return (
              <TouchableOpacity key={t.k} style={styles.aRow} onPress={() => openRow(t.k, rest)} accessibilityLabel={`${KIND[t.k].row} ${rest.length}건`}>
                <Text style={styles.aRowT}>{KIND[t.k].row}</Text>
                <Text style={styles.aRowC}>{rest.length} <Chevron dir="right" style={styles.aChev} /></Text>
              </TouchableOpacity>
            );
          })}
        </View>
      )}

      {/* 처음 온 회원: 시작 순서 */}
      {isNew && (
        <View style={styles.mSteps}>
          {steps.map((st, i) => (
            <View key={st.label} style={styles.mStep}>
              <View style={[styles.mStepNum, st.done && styles.mStepNumDone]}>
                <Text style={[styles.mStepNumT, st.done && styles.mStepDoneT]}>{st.done ? '✓' : i + 1}</Text>
              </View>
              <Text style={[styles.mStepT, st.done && styles.mStepDoneT]}>{st.label}</Text>
            </View>
          ))}
        </View>
      )}

      {/* 남은 이용권 (2단계 안에 확인) */}
      <TouchableOpacity
        style={styles.mCredit}
        onPress={() => router.push({ pathname: '/profile', params: { open: 'credits' } })}
        accessibilityLabel={`남은 이용권 ${remainingSessions ?? 0}회`}
      >
        <Text style={styles.mCreditL}>남은 이용권</Text>
        <Text style={styles.mCreditV}>
          {remainingSessions === null ? '-' : <CountUp value={remainingSessions} format={(n) => `${n}회`} />}
          {inUseSessions > 0 && remainingSessions ? <Text style={styles.mCreditS}>  진행 중 {Math.min(inUseSessions, remainingSessions)}회</Text> : null}
          {freeSessions > 0 && <Text style={styles.mCreditS}>  무료 {freeSessions}회 포함</Text>} <Chevron dir="right" size={15} />
        </Text>
      </TouchableOpacity>

      {/* 프로필이 비어 있으면 (보라 카드에서 안내하지 않을 때만) 한 줄로 */}
      {!isNew && profileFillState?.next && (profileGaps.length > 0 || profileFillState.pct < FILL_NUDGE_BELOW) && (
        <TouchableOpacity style={styles.aWait} onPress={() => router.push({ pathname: '/profile', params: { open: 'profile' } })} accessibilityLabel="프로필 채우기">
          <Text style={styles.aWaitT}>프로필 {profileFillState.pct}% · {profileFillState.next.hint}</Text>
          <Text style={styles.aAct}>채우기 <Chevron dir="right" size={15} /></Text>
        </TouchableOpacity>
      )}

      {/* 다가오는 소개팅 (회원 홈은 내용이 짧아 구획 띠 없이 한 판으로 둔다) */}
      {upcomingList.length > 0 && (
        <>
          <Text style={styles.aH3}>다가오는 소개팅</Text>
          {upcomingList.slice(0, 2).map((m) => {
            const d = new Date(m.meeting_scheduled_at);
            return (
              <TouchableOpacity key={m.id} style={styles.aMeet} onPress={() => setMatchSheet({ title: '소개팅 예정', ids: [m.id] })} accessibilityLabel={`${m.partner?.name ?? '상대'}님 소개팅 보기`}>
                <View style={styles.aDate}>
                  <Text style={styles.aDateD}>{d.getDate()}</Text>
                  <Text style={styles.aDateW}>{WEEK[d.getDay()]}</Text>
                </View>
                <View style={{ flex: 1 }}>
                  <Text style={styles.aWho}>{m.partner?.name ?? '상대'}님</Text>
                  <Text style={styles.aWhen}>{meetTime(m.meeting_scheduled_at)} · 연락처는 채팅에</Text>
                </View>
              </TouchableOpacity>
            );
          })}
          {upcomingList.length > 2 && (
            <TouchableOpacity style={styles.aMeetMore} onPress={() => setMatchSheet({ title: `다가오는 소개팅 ${upcomingList.length}건`, ids: upcomingList.map((m) => m.id) })}>
              <Text style={styles.aWaitT}>+ {upcomingList.length - 2}건 더 보기</Text>
            </TouchableOpacity>
          )}
        </>
      )}

      {/* 답을 기다리는 소개 · 지난 소개 (회색 한 줄) */}
      {waitingList.length > 0 && (
        <TouchableOpacity style={styles.aWait} onPress={() => setMatchSheet({ title: `답을 기다리는 소개 ${waitingList.length}건`, ids: waitingList.map((m) => m.id) })} accessibilityLabel={`답을 기다리는 소개 ${waitingList.length}건 보기`}>
          <Text style={styles.aWaitT}>답을 기다리는 소개 {waitingList.length}건</Text>
          <Text style={styles.aAct}>보기 <Chevron dir="right" size={15} /></Text>
        </TouchableOpacity>
      )}
      {pastList.length > 0 && (
        <TouchableOpacity style={styles.aWait} onPress={() => setMatchSheet({ title: `지난 소개 ${pastList.length}건`, ids: pastList.map((m) => m.id) })} accessibilityLabel={`지난 소개 ${pastList.length}건 보기`}>
          <Text style={styles.aWaitT}>지난 소개 {pastList.length}건</Text>
          <Text style={styles.aAct}>보기 <Chevron dir="right" size={15} /></Text>
        </TouchableOpacity>
      )}
      <View style={{ height: 32 }} />

      <ReviewSheet
        visible={reviewTarget !== null}
        partnerName={reviewPartnerName}
        metName={reviewTarget ? receivedMatches.find((m: any) => m.id === reviewTarget.matchId)?.partner?.name : undefined}
        onClose={() => setReviewTarget(null)}
        onSubmit={async (rating, content) => {
          if (!reviewTarget || !user) return;
          const { error } = await submitReview({ ...reviewTarget, hopefulId: user.id, rating, content });
          // 다른 기기에서 이미 남긴 경우(같은 매칭 중복)는 완료로 본다
          const duplicate = (error as any)?.code === '23505';
          if (error && !duplicate) {
            toast.show('후기 등록 중 오류가 발생했습니다', 'error');
            return;
          }
          if (duplicate) {
            setReviewedMatchIds((prev) => [...prev, reviewTarget.matchId]);
            setReviewTarget(null);
            toast.show('이미 후기를 남겼어요', 'info');
            return;
          }
          setReviewedMatchIds((prev) => [...prev, reviewTarget.matchId]);
          setReviewTarget(null);
          toast.show('후기를 남겼어요. 감사합니다', 'success');
        }}
      />

      <AvailableDatesSheet
        visible={datesTarget !== null}
        onClose={() => setDatesTarget(null)}
        confirmLabel={datesTarget?.mode === 'reselect' ? '다시 맞춰보기' : '승인하기'}
        initialDates={(() => {
          const m = receivedMatches.find((x) => x.id === datesTarget?.matchId);
          // 지난 날짜는 다시 고를 수 없으므로 빼고 보여준다
          const today = toDateKey(new Date());
          return m ? ((m.isHopeful1 ? m.available_dates_1 : m.available_dates_2) ?? []).filter((d: string) => d >= today) : [];
        })()}
        onConfirm={(dates) => {
          if (!datesTarget) return;
          if (datesTarget.mode === 'approve') handleApproveMatch(datesTarget.matchId, dates);
          else handleReselectDates(datesTarget.matchId, dates);
        }}
      />

      {/* 소개 카드 / 상대 프로필 시트 */}
      <BottomSheet visible={changeTarget !== null} onClose={() => setChangeTarget(null)} title="일정 변경·취소 요청">
        <Text style={styles.changeHint}>담당 파트너에게 채팅으로 요청이 가요. 파트너가 상대와 조율한 뒤 알려드려요.</Text>
        <View style={styles.changeOptions}>
          {([['date', '일정을 바꾸고 싶어요'], ['cancel', '이번 소개를 취소하고 싶어요']] as const).map(([k, label]) => (
            <TouchableOpacity key={k} style={[styles.changeOption, changeKind === k && styles.changeOptionOn]} onPress={() => setChangeKind(k)} accessibilityLabel={label}>
              <Text style={[styles.changeOptionText, changeKind === k && styles.changeOptionTextOn]}>{label}</Text>
            </TouchableOpacity>
          ))}
        </View>
        <TextInput
          style={styles.changeInput}
          placeholder="파트너에게 남길 말 (선택)"
          placeholderTextColor="#98959E"
          value={changeNote}
          onChangeText={setChangeNote}
          multiline
          maxLength={200}
        />
        <TouchableOpacity style={[styles.changeSend, sendingChange && styles.buttonDisabled]} onPress={sendChangeRequest} disabled={sendingChange} accessibilityLabel="파트너에게 요청 보내기">
          {sendingChange ? <ActivityIndicator color="#fff" /> : <Text style={styles.changeSendText}>파트너에게 요청 보내기</Text>}
        </TouchableOpacity>
      </BottomSheet>

      <BottomSheet push visible={matchSheet !== null} onClose={() => setMatchSheet(null)} title={sheetProfile ? '소개팅 상대' : matchSheet?.title}>
        {sheetProfile ? (
          <>
            {matchSheet && matchSheet.ids.length > 0 && !(matchSheet.ids.length === 1 && matchSheet.profileOf && sheetItems[0] && !(sheetItems[0].isHopeful1 ? sheetItems[0].hopeful_1_approved : sheetItems[0].hopeful_2_approved)) && (
              <TouchableOpacity onPress={() => setMatchSheet({ ...matchSheet, profileOf: undefined })} style={styles.mBack} accessibilityLabel="소개 카드로 돌아가기">
                <Text style={styles.mBackT}>‹ 소개 카드로</Text>
              </TouchableOpacity>
            )}
            {sheetProfile.partner && <MemberProfileView member={sheetProfile.partner} />}
            {/* 파트너가 제안하며 남긴 한마디: 답하기 전에 보이게 프로필 바로 아래에 */}
            {!!sheetProfile.partner_note && (
              <View style={styles.noteBox}>
                <IconText name="chatbubble-outline" style={styles.noteLabel}>파트너 한마디</IconText>
                <Text style={styles.noteText}>{sheetProfile.partner_note}</Text>
              </View>
            )}
            {/* 아직 답하지 않은 소개: 프로필을 보고 바로 답한다 */}
            {!(sheetProfile.isHopeful1 ? sheetProfile.hopeful_1_approved : sheetProfile.hopeful_2_approved) && (
              <View style={[styles.requestActions, { marginTop: 16 }]}>
                <TouchableOpacity
                  style={[styles.approveBtn, processingId === sheetProfile.id && styles.buttonDisabled]}
                  onPress={() => { const id = sheetProfile.id; setMatchSheet(null); setDatesTarget({ matchId: id, mode: 'approve' }); }}
                  disabled={processingId !== null}
                >
                  <Text style={styles.approveBtnText}>{processingId === sheetProfile.id ? '처리 중...' : '승인'}</Text>
                </TouchableOpacity>
                <TouchableOpacity
                  style={[styles.rejectBtn, processingId === sheetProfile.id && styles.buttonDisabled]}
                  onPress={async () => {
                    const id = sheetProfile.id;
                    setMatchSheet(null); setRejectReasons([]); setNextWish(''); setRejectTarget(id);
                  }}
                  disabled={processingId !== null}
                >
                  <Text style={styles.rejectBtnText}>{processingId === sheetProfile.id ? '처리 중...' : '거절'}</Text>
                </TouchableOpacity>
              </View>
            )}
            {sheetProfile.partner && <SafetyActions targetId={sheetProfile.partner.id} targetName={sheetProfile.partner.name} context="match" />}
          </>
        ) : (
          sheetItems.map((item) => <View key={item.id}>{renderMatchCard(item)}</View>)
        )}
      </BottomSheet>

      {/* 만남 다음 날 안전 확인 (알림에서 열림) */}
      <BottomSheet visible={!!safetyCheck} onClose={() => setSafetyCheck(null)} title="만남은 괜찮으셨나요?">
        <Text style={styles.safetyLead}>{safetyCheck?.partner?.name}님과의 만남 중 불편한 일이 있었다면 알려 주세요. 알려 준 사실은 상대에게 알리지 않아요</Text>
        <TouchableOpacity style={styles.safetyOk} onPress={() => { setSafetyCheck(null); toast.show('다행이에요. 좋은 인연을 응원할게요', 'success'); }} accessibilityLabel="괜찮았어요">
          <Text style={styles.safetyOkText}>괜찮았어요</Text>
        </TouchableOpacity>
        <TouchableOpacity style={styles.safetyBad} onPress={() => { const p = safetyCheck?.partner; setSafetyCheck(null); if (p) setReportFor({ id: p.id, name: p.name }); }} accessibilityLabel="불편한 일이 있었어요">
          <Text style={styles.safetyBadText}>불편한 일이 있었어요</Text>
        </TouchableOpacity>
      </BottomSheet>
      {/* 소개 거절: 되돌릴 수 없어 한 번 더 묻고, 이유는 골라도 되고 안 골라도 된다 */}
      <BottomSheet visible={!!rejectTarget} onClose={() => setRejectTarget(null)} title="이번 소개를 거절할까요?">
        <Text style={styles.rejectLead}>거절하면 되돌릴 수 없어요. 이용권은 차감되지 않아요</Text>
        <Text style={styles.rejectAsk}>이유를 고르면 파트너가 다음 소개에 참고해요 (선택)</Text>
        <View style={styles.rejectChips}>
          {REJECT_REASONS.map((r) => {
            const on = rejectReasons.includes(r);
            return (
              <TouchableOpacity key={r} style={[styles.rejectChip, on && styles.rejectChipOn]} onPress={() => setRejectReasons(on ? rejectReasons.filter((x) => x !== r) : [...rejectReasons, r])} aria-selected={on} accessibilityLabel={`거절 이유 ${r}`}>
                <Text style={[styles.rejectChipT, on && styles.rejectChipTOn]}>{r}</Text>
              </TouchableOpacity>
            );
          })}
        </View>
        {wishOk && (
          <TextInput
            style={[styles.impressionInput, { marginTop: 12, marginBottom: 0 }]}
            value={nextWish}
            onChangeText={(t) => setNextWish(t.slice(0, NEXT_WISH_MAX))}
            placeholder="다음엔 이런 분이면 좋겠어요 (선택)"
            placeholderTextColor="#BAB7C0"
            accessibilityLabel="다음엔 이런 분이면 좋겠어요"
          />
        )}
        <Text style={styles.rejectNote}>상대에게는 거절한 사람과 이유를 알리지 않아요</Text>
        <TouchableOpacity
          style={[styles.rejectConfirm, processingId !== null && styles.buttonDisabled]}
          disabled={processingId !== null}
          onPress={() => { const id = rejectTarget; setRejectTarget(null); if (user && nextWish.trim()) saveNextWish(user.id, nextWish).catch(() => {}); if (id) handleRejectMatch(id, rejectReasons.join(', ') || undefined); }}
          accessibilityLabel="거절하기"
        >
          <Text style={styles.rejectConfirmT}>거절하기</Text>
        </TouchableOpacity>
      </BottomSheet>
      {reportFor && <SafetyActions key={reportFor.id} targetId={reportFor.id} targetName={reportFor.name} context="match" variant="none" openReport onClose={() => setReportFor(null)} />}
    </ScrollView>
  );
}

const styles = StyleSheet.create({
  waitStats: { flexDirection: 'row', alignItems: 'center', backgroundColor: 'rgba(255,255,255,0.14)', borderRadius: 12, paddingVertical: 10, marginTop: 14 },
  waitStat: { flex: 1, alignItems: 'center' },
  waitStatV: { color: '#fff', fontSize: 16, fontWeight: '800' },
  waitStatL: { color: 'rgba(255,255,255,0.75)', fontSize: 11, marginTop: 2 },
  waitStatDiv: { width: 1, height: 24, backgroundColor: 'rgba(255,255,255,0.25)' },
  heroSkip: { position: 'absolute', top: 16, right: 16, width: 32, height: 32, borderRadius: 16, alignItems: 'center', justifyContent: 'center', backgroundColor: 'rgba(255,255,255,0.16)', zIndex: 1 },
  heroSkipT: { color: '#fff', fontSize: 15, fontWeight: '700' },
  changeLink: { alignSelf: 'center', paddingVertical: 12, paddingHorizontal: 8, marginTop: 4 },
  changeLinkText: { fontSize: 13, color: '#65626B', textDecorationLine: 'underline' },
  changeHint: { fontSize: 13, color: '#65626B', lineHeight: 19, marginBottom: 14 },
  changeOptions: { gap: 8 },
  changeOption: { borderWidth: 1, borderColor: '#E4E1EA', borderRadius: 10, paddingVertical: 14, paddingHorizontal: 14 },
  changeOptionOn: { borderColor: '#5B21FF', backgroundColor: '#F7F5FA' },
  changeOptionText: { fontSize: 15, color: '#322F38' },
  changeOptionTextOn: { color: '#5B21FF', fontWeight: '700' },
  changeInput: { marginTop: 12, borderWidth: 1, borderColor: '#E4E1EA', borderRadius: 10, padding: 12, minHeight: 72, fontSize: 15, textAlignVertical: 'top' },
  changeSend: { marginTop: 16, backgroundColor: '#5B21FF', borderRadius: 10, minHeight: 50, alignItems: 'center', justifyContent: 'center' },
  changeSendText: { color: '#fff', fontSize: 16, fontWeight: '700' },
  aPage: { flex: 1, backgroundColor: '#fff' },
  aTop: { flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center', paddingHorizontal: 22, paddingTop: 20, paddingBottom: 6 },
  aHi: { fontSize: 15, color: '#6A6770' },
  aHero: { marginHorizontal: 20, marginTop: 12, backgroundColor: '#5B21FF', borderRadius: 22, padding: 22 },
  aHeroK: { fontSize: 14, color: 'rgba(255,255,255,0.85)' },
  aHeroN: { fontSize: 40, fontWeight: '800', color: '#fff', marginTop: 4, marginBottom: 14 },
  aHeroEmpty: { fontSize: 18, fontWeight: '700', color: '#fff', lineHeight: 26, marginTop: 8, marginBottom: 16 },
  aHeroTask: { flexDirection: 'row', alignItems: 'center', backgroundColor: 'rgba(255,255,255,0.14)', borderRadius: 14, padding: 14, gap: 12 },
  aHeroTaskT: { fontSize: 16, fontWeight: '700', color: '#fff' },
  aHeroTaskS: { fontSize: 13, color: 'rgba(255,255,255,0.85)', marginTop: 3 },
  aHeroBtn: { backgroundColor: '#fff', borderRadius: 12, paddingVertical: 10, paddingHorizontal: 16 },
  aHeroBtnWide: { backgroundColor: '#fff', borderRadius: 12, paddingVertical: 14, alignItems: 'center' },
  aHeroBtnT: { color: '#5B21FF', fontSize: 14, fontWeight: '700' },
  aList: { marginHorizontal: 20, marginTop: 10 },
  aRow: { flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center', paddingVertical: 16, paddingHorizontal: 2, borderBottomWidth: 1, borderBottomColor: '#F1EFF4' },
  aRowT: { fontSize: 16, color: '#18151E' },
  aRowC: { fontSize: 16, fontWeight: '700', color: '#5B21FF' },
  aChev: { fontSize: 16, fontWeight: '400', color: '#C4C1CA' },
  aStats: { flexDirection: 'row', marginHorizontal: 20, paddingVertical: 8 },
  aStat: { flex: 1, alignItems: 'center' },
  aStatMid: { borderLeftWidth: 1, borderRightWidth: 1, borderColor: '#F1EFF4' },
  aStatV: { fontSize: 19, fontWeight: '700', color: '#18151E' },
  aStatL: { fontSize: 12, color: '#8F8C95', marginTop: 3 },
  band: { height: 8, backgroundColor: '#F4F2F7', marginTop: 24 },
  allyCard: { marginHorizontal: 20, backgroundColor: '#F6F3FF', borderRadius: 16, padding: 16 },
  allyTop: { flexDirection: 'row', alignItems: 'center', gap: 12 },
  allyKicker: { fontSize: 12, color: '#6E5BB8', fontWeight: '600' },
  allyBig: { fontSize: 28, fontWeight: '800', color: '#18151E', marginTop: 2 },
  allySub: { fontSize: 13, color: '#65626B', marginTop: 2 },
  faces: { flexDirection: 'row', alignItems: 'center' },
  face: { borderWidth: 2, borderColor: '#F6F3FF', borderRadius: 20 },
  faceMore: { width: 40, height: 40, borderRadius: 20, backgroundColor: '#E6DEFF', alignItems: 'center', justifyContent: 'center' },
  faceMoreT: { fontSize: 12, fontWeight: '700', color: '#5B21FF' },
  allyCta: { marginTop: 14, backgroundColor: '#5B21FF', borderRadius: 12, paddingVertical: 13, alignItems: 'center' },
  allyCtaT: { color: '#fff', fontSize: 15, fontWeight: '700' },
  allyManage: { flexDirection: 'row', alignItems: 'center', justifyContent: 'center', gap: 6, paddingTop: 12 },
  allyManageT: { fontSize: 13, color: '#65626B', fontWeight: '600' },
  allyEmpty: { flexDirection: 'row', alignItems: 'center', gap: 12, marginHorizontal: 20, padding: 14, borderRadius: 16, borderWidth: 1, borderColor: '#E9E3FF', backgroundColor: '#FBFAFF' },
  allyEmptyIcon: { width: 44, height: 44, borderRadius: 22, backgroundColor: '#F1ECFF', alignItems: 'center', justifyContent: 'center' },
  allyFind: { fontSize: 14, fontWeight: '700', color: '#5B21FF' },
  allyBadge: { backgroundColor: '#5B21FF', borderRadius: 10, paddingHorizontal: 8, paddingVertical: 3 },
  allyBadgeT: { color: '#fff', fontSize: 12, fontWeight: '700' },
  aH3: { fontSize: 17, fontWeight: '700', color: '#18151E', marginHorizontal: 22, marginTop: 20, marginBottom: 10 },
  aNone: { fontSize: 14, color: '#8F8C95', marginHorizontal: 22, marginBottom: 6 },
  aMeet: { flexDirection: 'row', alignItems: 'center', gap: 14, marginHorizontal: 20, marginBottom: 10 },
  aDate: { width: 52, alignItems: 'center', backgroundColor: '#F4F1FF', borderRadius: 12, paddingVertical: 8 },
  aDateD: { fontSize: 18, fontWeight: '700', color: '#5B21FF' },
  aDateW: { fontSize: 11, color: '#5B21FF' },
  aWho: { fontSize: 15, fontWeight: '600', color: '#18151E' },
  aWhen: { fontSize: 13, color: '#8F8C95', marginTop: 2 },
  aWait: { flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center', marginHorizontal: 20, marginTop: 14, paddingVertical: 14, borderTopWidth: 1, borderTopColor: '#F1EFF4' },
  aWaitT: { fontSize: 15, color: '#322F38', flexShrink: 1 },
  // 누를 수 있는 줄의 동작 표시 (무엇을 하는 줄인지 알려준다)
  aAct: { fontSize: 14, fontWeight: '600', color: '#5B21FF', marginLeft: 12, flexShrink: 0 },
  guide: { marginHorizontal: 20, marginTop: 18, padding: 16, borderRadius: 16, borderWidth: 1, borderColor: '#E9E2FF', backgroundColor: '#FBFAFF' },
  guideHead: { flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center', marginBottom: 4 },
  guideTitle: { fontSize: 15, fontWeight: '700', color: '#18151E' },
  guideCount: { fontSize: 13, fontWeight: '700', color: '#5B21FF' },
  guideRow: { flexDirection: 'row', alignItems: 'center', gap: 12, paddingVertical: 9 },
  guideNum: { width: 26, height: 26, borderRadius: 13, backgroundColor: '#EEECF1', alignItems: 'center', justifyContent: 'center' },
  guideNumDone: { backgroundColor: '#EEECF1' },
  guideNumNow: { backgroundColor: '#5B21FF' },
  guideNumT: { fontSize: 13, fontWeight: '700', color: '#8F8C95' },
  guideNumNowT: { color: '#fff' },
  guideLabel: { fontSize: 15, color: '#54515A' },
  guideLabelNow: { color: '#18151E', fontWeight: '700' },
  guideDoneT: { color: '#B1AEB7' },
  guideSub: { fontSize: 12, color: '#8F8C95', marginTop: 2 },
  aMeetMore: { marginHorizontal: 22, paddingVertical: 6 },
  mBadge: { alignSelf: 'flex-start', backgroundColor: 'rgba(255,255,255,0.22)', color: '#fff', fontSize: 11, fontWeight: '800', paddingHorizontal: 7, paddingVertical: 3, borderRadius: 6, marginBottom: 8, overflow: 'hidden' },
  mHeroT: { fontSize: 26, fontWeight: '800', color: '#fff', marginTop: 6, marginBottom: 14, lineHeight: 34 },
  mHeroSub: { fontSize: 14, color: 'rgba(255,255,255,0.9)', lineHeight: 21 },
  mHeroBtnT: { color: '#5B21FF', fontSize: 15, fontWeight: '700' },
  mSteps: { marginHorizontal: 20, marginTop: 14 },
  mStep: { flexDirection: 'row', alignItems: 'center', gap: 12, paddingVertical: 10 },
  mStepNum: { width: 26, height: 26, borderRadius: 13, backgroundColor: '#F4F1FF', alignItems: 'center', justifyContent: 'center' },
  mStepNumDone: { backgroundColor: '#EEECF1' },
  mStepNumT: { fontSize: 13, fontWeight: '700', color: '#5B21FF' },
  mStepT: { fontSize: 15, color: '#54515A' },
  mStepDoneT: { color: '#B1AEB7' },
  mCredit: { flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center', marginHorizontal: 20, marginTop: 18, paddingVertical: 16, paddingHorizontal: 18, borderRadius: 16, backgroundColor: '#F7F5FA' },
  mCreditL: { fontSize: 15, color: '#54515A' },
  mCreditV: { fontSize: 16, fontWeight: '700', color: '#18151E' },
  mCreditS: { fontSize: 12, fontWeight: '400', color: '#8F8C95' },
  mBack: { paddingVertical: 6, marginBottom: 6, alignSelf: 'flex-start' },
  mBackT: { fontSize: 14, color: '#5B21FF', fontWeight: '600' },
  findPartnerBtn: {
    backgroundColor: '#5B21FF',
    borderRadius: 10,
    paddingVertical: 14,
    paddingHorizontal: 28,
    marginTop: 20,
  },
  findPartnerBtnText: {
    color: '#fff',
    fontSize: 14,
    fontWeight: '700',
  },
  requestCard: {
    backgroundColor: '#F7F4FF',
    borderRadius: 12,
    padding: 16,
    marginBottom: 12,
    borderLeftWidth: 4,
    borderLeftColor: '#5B21FF',
  },
  requestHeader: {
    marginBottom: 12,
  },
  requestTitle: {
    fontSize: 16,
    fontWeight: '700',
    color: '#322F38',
    marginBottom: 4,
  },
  requestDate: {
    fontSize: 12,
    color: '#736F7A',
  },
  partnerInfo: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 12,
    marginBottom: 12,
  },
  meetingBox: {
    backgroundColor: '#F1ECFF',
    borderRadius: 10,
    padding: 14,
    gap: 8,
  },
  meetingDate: {
    fontSize: 15,
    fontWeight: '700',
    color: '#5B21FF',
  },
  openChatBtn: {
    alignSelf: 'flex-start',
    borderWidth: 1,
    borderColor: '#5B21FF',
    borderRadius: 8,
    paddingHorizontal: 14,
    paddingVertical: 8,
  },
  openChatBtnText: {
    fontSize: 13,
    fontWeight: '700',
    color: '#5B21FF',
  },
  aH3Row: { flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center', marginHorizontal: 22, marginTop: 20, marginBottom: 10 },
  schGroup: { marginBottom: 14 },
  schDay: { fontSize: 13, fontWeight: '700', color: '#54515A', marginBottom: 6 },
  schRow: { flexDirection: 'row', alignItems: 'center', gap: 10, paddingVertical: 11, borderBottomWidth: 1, borderBottomColor: '#F1EFF4' },
  schTime: { width: 44, fontSize: 13, color: '#5B21FF', fontWeight: '700' },
  schWho: { flex: 1, fontSize: 14, color: '#322F38' },
  schAct: { fontSize: 13, color: '#E5484D', fontWeight: '600' },
  schChev: { fontSize: 16, color: '#CBC8D1' },
  noteBox: { backgroundColor: '#F7F4FF', borderRadius: 10, paddingHorizontal: 12, paddingVertical: 10, marginTop: 10 },
  noteLabel: { fontSize: 12, color: '#5B21FF', fontWeight: '700', marginBottom: 2 },
  noteText: { fontSize: 13, color: '#434049', lineHeight: 19 },
  rejectLead: { fontSize: 14, color: '#434049', lineHeight: 21, marginBottom: 14 },
  rejectAsk: { fontSize: 13, color: '#65626B', fontWeight: '600', marginBottom: 8 },
  rejectChips: { flexDirection: 'row', flexWrap: 'wrap', gap: 8 },
  rejectChip: { borderWidth: 1, borderColor: '#DCD9E2', borderRadius: 999, paddingHorizontal: 12, paddingVertical: 8 },
  rejectChipOn: { borderColor: '#5B21FF', backgroundColor: '#F1ECFF' },
  rejectChipT: { fontSize: 13, color: '#54515A' },
  rejectChipTOn: { color: '#5B21FF', fontWeight: '600' },
  rejectNote: { fontSize: 12, color: '#736F7A', marginTop: 12, marginBottom: 16 },
  rejectConfirm: { height: 50, borderRadius: 12, backgroundColor: '#E5484D', alignItems: 'center', justifyContent: 'center' },
  rejectConfirmT: { fontSize: 15, fontWeight: '700', color: '#fff' },
  prepBox: { marginHorizontal: 20, marginTop: 12, borderRadius: 16, backgroundColor: '#F8F7FA', padding: 16, gap: 10 },
  prepHead: { fontSize: 14, fontWeight: '700', color: '#5B21FF' },
  prepTitle: { fontSize: 15, fontWeight: '700', color: '#322F38' },
  prepRow: { flexDirection: 'row', alignItems: 'center', gap: 10 },
  prepNo: { width: 22, height: 22, borderRadius: 11, backgroundColor: '#EDE4FF', color: '#5B21FF', fontSize: 12, fontWeight: '700', textAlign: 'center', lineHeight: 22, overflow: 'hidden' },
  prepT: { flex: 1, fontSize: 14, fontWeight: '600', color: '#322F38' },
  prepD: { fontSize: 13, color: '#6E6A75', fontWeight: '400' },
  tipsToggle: { marginTop: 10, paddingVertical: 4 },
  tipsToggleText: { fontSize: 13, color: '#54515A', fontWeight: '600' },
  tipsBox: { backgroundColor: '#fff', borderRadius: 10, padding: 10, marginTop: 4, gap: 4 },
  tipsLine: { fontSize: 12, color: '#54515A', lineHeight: 18 },
  safetyLead: { fontSize: 14, color: '#434049', lineHeight: 21, marginBottom: 16 },
  safetyOk: { height: 50, borderRadius: 12, backgroundColor: '#5B21FF', alignItems: 'center', justifyContent: 'center' },
  safetyOkText: { fontSize: 15, fontWeight: '700', color: '#fff' },
  safetyBad: { alignSelf: 'center', paddingVertical: 14 },
  safetyBadText: { fontSize: 14, color: '#E5484D', textDecorationLine: 'underline' },
  meetingPlace: { fontSize: 13, color: '#322F38', fontWeight: '600', lineHeight: 20, marginTop: 8 },
  meetingPlaceSub: { fontSize: 12, color: '#6E6A75', fontWeight: '400' },
  meetingHint: {
    fontSize: 12,
    color: '#65626B',
  },
  partnerProfileLink: {
    fontSize: 13,
    fontWeight: '600',
    color: '#5B21FF',
    paddingVertical: 6,
    paddingLeft: 12,
  },
  partnerName: {
    fontSize: 14,
    fontWeight: '600',
    color: '#322F38',
    marginBottom: 2,
  },
  partnerDetail: {
    fontSize: 12,
    color: '#65626B',
  },
  timeline: {
    flexDirection: 'row',
    alignItems: 'center',
    marginBottom: 12,
  },
  timelineStep: {
    alignItems: 'center',
    flex: 1,
  },
  timelineCircle: {
    width: 32,
    height: 32,
    borderRadius: 16,
    justifyContent: 'center',
    alignItems: 'center',
    marginBottom: 8,
    borderWidth: 2,
  },
  timelineComplete: {
    backgroundColor: '#5B21FF',
    borderColor: '#5B21FF',
  },
  timelinePending: {
    backgroundColor: '#fff',
    borderColor: '#DCD9E2',
  },
  timelineDisabled: {
    backgroundColor: '#EFEDF2',
    borderColor: '#DFDCE5',
  },
  timelineIcon: {
    fontSize: 14,
    fontWeight: '700',
    color: '#fff',
  },
  timelineLabel: {
    fontSize: 10,
    color: '#65626B',
    textAlign: 'center',
  },
  timelineLine: {
    height: 2,
    flex: 1,
    backgroundColor: '#DCD9E2',
    marginBottom: 20,
  },
  requestActions: {
    flexDirection: 'row',
    gap: 10,
  },
  approveBtn: {
    flex: 1,
    backgroundColor: '#5B21FF',
    borderRadius: 8,
    paddingVertical: 12,
    alignItems: 'center',
  },
  approveBtnText: {
    color: '#fff',
    fontWeight: '600',
    fontSize: 14,
  },
  rejectBtn: {
    flex: 1,
    backgroundColor: '#fff',
    borderRadius: 8,
    borderWidth: 1,
    borderColor: '#DCD9E2',
    paddingVertical: 12,
    alignItems: 'center',
  },
  rejectBtnText: {
    color: '#65626B',
    fontWeight: '600',
    fontSize: 14,
  },
  buttonDisabled: {
    opacity: 0.6,
  },
  waitingMessage: {
    backgroundColor: '#F1ECFF',
    borderRadius: 8,
    paddingVertical: 12,
    paddingHorizontal: 12,
    alignItems: 'center',
  },
  waitingText: {
    color: '#5B21FF',
    fontSize: 12,
    fontWeight: '500',
  },
  waitingSub: {
    color: '#6E6A75',
    fontSize: 11,
    marginTop: 4,
  },
  reviewBtn: {
    marginTop: 10,
    borderWidth: 1,
    borderColor: '#5B21FF',
    borderRadius: 10,
    paddingVertical: 12,
    alignItems: 'center',
  },
  reviewBtnText: {
    color: '#5B21FF',
    fontSize: 14,
    fontWeight: '600',
  },
  reviewDoneText: {
    marginTop: 10,
    fontSize: 13,
    color: '#6E6A75',
    textAlign: 'center',
  },
  afterCareSection: {
    backgroundColor: '#F9F0FF',
    borderRadius: 8,
    padding: 12,
  },
  impRow: { flexDirection: 'row', alignItems: 'center', gap: 10, backgroundColor: '#F8F7FA', borderRadius: 10, paddingHorizontal: 12, paddingVertical: 10, marginTop: 10 },
  impText: { flex: 1, fontSize: 13, color: '#434049', lineHeight: 19 },
  impAct: { fontSize: 13, color: '#5B21FF', fontWeight: '600' },
  impEditBox: { marginTop: 10 },
  impEditBtns: { flexDirection: 'row', justifyContent: 'flex-end', alignItems: 'center', gap: 16 },
  impCancel: { fontSize: 14, color: '#6E6A75' },
  impSave: { backgroundColor: '#5B21FF', borderRadius: 10, paddingHorizontal: 18, height: 38, alignItems: 'center', justifyContent: 'center', minWidth: 64 },
  impSaveT: { fontSize: 14, fontWeight: '700', color: '#fff' },
  impressionInput: { borderWidth: 1, borderColor: '#DCD9E2', borderRadius: 10, paddingHorizontal: 12, height: 44, fontSize: 14, color: '#322F38', backgroundColor: '#fff', marginBottom: 10 },
  afterCareLabel: {
    fontSize: 12,
    color: '#65626B',
    marginBottom: 10,
    fontWeight: '500',
  },
  afterCareDeadline: {
    fontSize: 12,
    color: '#6E6A75',
    marginBottom: 8,
  },
  afterCareButtons: {
    gap: 8,
  },
  afterCareBtn: {
    backgroundColor: '#fff',
    borderRadius: 8,
    borderWidth: 1,
    borderColor: '#DCD9E2',
    paddingVertical: 12,
    alignItems: 'center',
  },
  afterCarePrimary: {
    backgroundColor: '#5B21FF',
    borderColor: '#5B21FF',
  },
  afterCareDanger: {
    borderColor: '#FF6B6B',
  },
  afterCareBtnText: {
    fontWeight: '600',
    fontSize: 12,
    color: '#322F38',
  },
});
