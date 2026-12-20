import React, { useState, useEffect, useRef, useCallback } from 'react';
import SkeletonScreen from '@/components/Skeleton';
import { IconText, SearchInput, Icon, Chevron } from '@/components/Icon';
import { flipProps, useFlip } from '@/hooks/use-flip';
import { useSlidingIndicator } from '@/hooks/use-sliding-indicator';
import { feeText, isFreeFee } from '@/lib/fee';
import { usePullRefresh } from '@/hooks/use-pull-refresh';
import { Animated, View, Text, ScrollView, StyleSheet, TouchableOpacity, ActivityIndicator, FlatList, TextInput } from 'react-native';
import { useFocusEffect, useLocalSearchParams, useRouter } from 'expo-router';
import { isPartnerIntroWritten } from '@/lib/partnerIntroState';
import { useFocusPolling } from '@/hooks/use-focus-polling';
import { supabase } from '@/lib/supabase';
import { approveJoin, requestJoin } from '@/lib/join';
import { useAuth } from '@/contexts/AuthContext';
import { useToast } from '@/contexts/ToastContext';
import { formatRegions, partnerIntro } from '@/lib/format';
import { fetchConnectorReviews, fetchReviewSummaries, Review, ReviewSummary } from '@/lib/reviews';
import ReviewList from '@/components/ReviewList';
import SafetyActions from '@/components/SafetyActions';
import MemberProfileView from '@/components/MemberProfileView';
import { useMemberFilter } from '@/components/MemberFilter';
import { BulkMessageRow } from '@/components/BulkMessage';
import InviteSheet from '@/components/InviteSheet';
import PartnerComposition from '@/components/PartnerComposition';
import BottomSheet from '@/components/BottomSheet';
import { Avatar, PhotoList } from '@/components/ProfilePhoto';
import { purchasePackage, getCredit, getFreeCredit, freeWithinAvailable, fetchFreeGiven, grantFreeCredit, FREE_COUNT_OPTIONS, PACKAGE_OPTIONS } from '@/lib/payments';
import { useConfirm } from '@/contexts/ConfirmContext';
import NotificationBell from '@/components/NotificationBell';
import { createNotification } from '@/lib/notifications';
import PartnerMemberNote from '@/components/PartnerMemberNote';
import ProfileFillRequest from '@/components/ProfileFillRequest';
import { fetchVerifiedIds } from '@/lib/memberNotes';
import { fetchPausedIds } from '@/lib/pause';
import { publicText } from '@/lib/contactGuard';
import { fetchMyNotes } from '@/lib/memberNotes';
import { hasContract } from '@/lib/contract';
import { recordConsents } from '@/lib/terms';
import ContractSheet from '@/components/ContractSheet';
import { daysSince, fetchLastIntroAt } from '@/lib/waiting';
import { fetchCoupleCount } from '@/lib/couples';

interface Connector {
  id: string;
  business_name: string;
  verified: boolean;
  created_at?: string;
  // hopeful 목록: 승인 여부와 파트너 정보
  name?: string;
  is_approved?: boolean;
  is_pending?: boolean;
  fee_per_session?: number;
  matching_count?: number;
  main_region?: string;
  service_description?: string;
  ally_connector_id?: string;
  ally_connector_name?: string;
  intro?: string;
  career?: string;
  partner_photo_urls?: string[];
  // connector가 받은 요청 목록: 회원 프로필 정보
  birth_date?: string;
  gender?: string;
  age?: number;
  photo_urls?: string[];
  height?: number;
  location?: string;
  job?: string;
  education?: string;
  bio?: string;
  religion?: string;
  smoking?: string;
  drinking?: string;
  body_type?: string;
}

type PublicStats = { id: string; near: number | null; near_few: boolean; recent: number; settled: number; mutual: number };
// 애프터 성사율은 만남이 이만큼 쌓였을 때만 보여준다 (몇 건으로 비율이 크게 흔들리지 않도록)
const AFTER_RATE_MIN = 5;
// 파트너 필터의 소개 지역 (회원 필터·동맹 필터와 같은 8개)
const PF_REGIONS = ['서울', '경기', '인천', '강원', '충청', '전라', '경상', '제주'];

export default function ConnectorsScreen() {
  const { user, refreshUser } = useAuth();
  const router = useRouter();
  const toast = useToast();
  const confirm = useConfirm();
  // 파트너: 무료 이용권을 이미 준 내 회원 (null = 서버 준비 전이라 기능 숨김)
  const [freeGiven, setFreeGiven] = useState<{ given: Map<string, number>; canChooseCount: boolean } | null>(null);
  const [freeCount, setFreeCount] = useState(1);
  const [granting, setGranting] = useState(false);
  // 회원: 이 파트너에게 쓸 수 있는 무료 이용권
  const [myFree, setMyFree] = useState({ free: 0, total: 0 });
  const [connectors, setConnectors] = useState<Connector[]>([]);
  const [allRequests, setAllRequests] = useState<any[]>([]);
  const [loading, setLoading] = useState(true);
  const [selectedConnector, setSelectedConnector] = useState<Connector | null>(null);
  const [requesting, setRequesting] = useState(false);
  const purchasingRef = useRef(false);
  const [processingId, setProcessingId] = useState<string | null>(null);
  const [search, setSearch] = useState('');
  // 파트너의 회원 탭 필터 (매칭 탭과 같은 필터)
  const memberFilter = useMemberFilter();
  // 회원이 없을 때 '초대장 보내기' (광고하기 시트)
  const [showInvite, setShowInvite] = useState(false);
  // 파트너 소개를 썼는지 (null = 모름). 안 썼으면 빈 회원 탭에서 초대장보다 소개 쓰기를 먼저 보여 준다
  const [introWritten, setIntroWritten] = useState<boolean | null>(null);
  useFocusEffect(
    useCallback(() => {
      if (user?.role !== 'connector') return;
      supabase.from('connectors').select('*').eq('id', user.id).maybeSingle()
        .then(({ data, error }) => setIntroWritten(error ? null : isPartnerIntroWritten(data)));
    }, [user?.id, user?.role])
  );
  // 내 회원 정렬: 최근 가입 순(기본) · 오래 기다린 순 · 이용권 남은 순
  const [memberSort, setMemberSort] = useState<'recent' | 'wait' | 'credit'>('recent');
  // 정렬을 바꾸면 회원 카드가 새 자리로 움직인다
  useFlip('members', memberSort);
  const [lastIntro, setLastIntro] = useState<Map<string, string>>(new Map());
  // 내가 쓴 회원 메모 (회원 탭 검색창에서 메모 내용으로도 찾는다)
  const [myNotes, setMyNotes] = useState<Map<string, string>>(new Map());
  useEffect(() => {
    if (user?.role !== 'connector') return;
    fetchMyNotes(user.id).then(setMyNotes).catch(() => {});
  }, [user?.id, selectedConnector?.id]);
  // 회원이 보는 파트너 정보 (회원 구성·실적)
  const [overview, setOverview] = useState<any | null>(null);
  // 고른 파트너의 커플 성사 수 (SQL 전이면 null → 줄을 숨김)
  const [coupleCount, setCoupleCount] = useState<number | null>(null);
  useEffect(() => {
    setCoupleCount(null);
    if (!selectedConnector?.id || user?.role !== 'hopeful') return;
    let alive = true;
    fetchCoupleCount(selectedConnector.id).then((n) => { if (alive) setCoupleCount(n); });
    return () => { alive = false; };
  }, [selectedConnector?.id]);
  // 회원이 파트너를 찾을 때 쓰는 필터 (지역 · 1회 비용 · 나와 맞는 회원 · 최근 활동)
  const [pfOpen, setPfOpen] = useState(false);
  const [pfRegions, setPfRegions] = useState<string[]>([]);
  const [pfFee, setPfFee] = useState<'all' | 'u3' | '3to5' | '5to10' | 'o10'>('all');
  const [pfNear, setPfNear] = useState(false);
  const [pfActive, setPfActive] = useState(false);
  // 희망자가 파트너를 고를 때 보는 지표 (add_partner_public_stats.sql 실행 전이면 null → 예전 지표만)
  const [publicStats, setPublicStats] = useState<Record<string, PublicStats> | null>(null);
  const [networkOverview, setNetworkOverview] = useState<any | null>(null);
  // 파트너 후기: 목록용 평균 별점 / 선택한 파트너의 후기 목록
  const [reviewSummaries, setReviewSummaries] = useState<Record<string, ReviewSummary>>({});
  const [reviews, setReviews] = useState<Review[] | null>(null);
  const [tabStatus, setTabStatus] = useState<'pending' | 'approved' | 'ally'>('approved');
  // 회원 탭 밑줄이 고른 칸으로 미끄러지듯 따라간다
  const subTabSlide = useSlidingIndicator(tabStatus);
  // 동맹 연결자들이 승인한 회원 (동맹 매칭 전에 어떤 회원인지 확인용)
  const [allyMembers, setAllyMembers] = useState<any[]>([]);
  // 파트너가 직접 만나 확인한 회원 (목록의 '✓ 확인' 표시)
  const [verifiedIds, setVerifiedIds] = useState<Set<string>>(new Set());
  // 소개를 잠시 쉬고 있는 회원
  const [pausedIds, setPausedIds] = useState<Set<string>>(new Set());
  const [myCredit, setMyCredit] = useState(0);
  const [selectedPackage, setSelectedPackage] = useState(PACKAGE_OPTIONS[0]);
  const [purchasing, setPurchasing] = useState(false);

  useEffect(() => {
    fetchConnectors();
  }, []);

  useFocusPolling(() => fetchConnectors(), 60000, !!user);
  // 파트너 지표는 무거운 계산이라 화면에 처음 들어올 때와 당겨서 새로고침할 때만 다시 불러온다
  const statsLoadedRef = useRef(false);
  const pullRefresh = usePullRefresh(() => { statsLoadedRef.current = false; return fetchConnectors(); });
  // 시트가 어떤 경로로 닫혀도 '이용권 구매' 모드는 풀린다
  useEffect(() => { if (!selectedConnector) setBuyFirst(false); }, [selectedConnector]);
  // 내 회원·동맹 회원 목록이 바뀌면 '직접 만나 확인' 표시를 다시 불러온다 (SQL 전이면 빈 목록)
  const memberIdsKey = user?.role === 'connector' ? [...allRequests.map((r: any) => r.id), ...allyMembers.map((m: any) => m.id)].sort().join(',') : '';
  useEffect(() => {
    if (!memberIdsKey) return;
    fetchVerifiedIds(memberIdsKey.split(',')).then(setVerifiedIds).catch(() => {});
    fetchPausedIds(memberIdsKey.split(',')).then(setPausedIds).catch(() => {});
  }, [memberIdsKey]);
  // '오래 기다린 순'을 고를 때만 마지막 소개 시각을 불러온다
  useEffect(() => {
    if (memberSort !== 'wait' || !allRequests.length) return;
    fetchLastIntroAt(allRequests.filter((r: any) => r.request_status === 'approved').map((r: any) => r.id)).then(setLastIntro).catch(() => {});
  }, [memberSort, memberIdsKey]);

  // 초대 링크로 들어온 회원: 초대한 파트너 정보를 바로 열어 준다
  const params = useLocalSearchParams<{ open?: string; tab?: string; buy?: string; allyOf?: string }>();
  // 동맹 화면의 '회원 프로필 보기'로 들어오면 그 파트너의 회원만 보여 준다
  const [allyOf, setAllyOf] = useState<string | null>(null);
  // 마이 › 이용권/결제에서 '이용권 구매하기'로 들어오면 구매 칸을 맨 위에 보여준다
  const [buyFirst, setBuyFirst] = useState(false);
  // 홈 '지금 할 일'의 가입 신청에서 들어오면 대기중 목록을 연다
  useEffect(() => {
    if (params.tab === 'pending' || params.tab === 'approved' || params.tab === 'ally') {
      setTabStatus(params.tab);
      setAllyOf(params.tab === 'ally' && params.allyOf ? params.allyOf : null);
      router.setParams({ tab: undefined, allyOf: undefined });
    }
  }, [params.tab, params.allyOf]);
  useEffect(() => {
    if (!params.open || user?.role !== 'hopeful' || loading) return;
    const target = connectors.find((c) => c.id === params.open);
    if (target) setSelectedConnector(target);
    const canBuy = !!target && !!target.is_approved;
    setBuyFirst(!!params.buy && canBuy);
    if (params.buy && !canBuy) toast.show('지금은 이 파트너의 이용권을 살 수 없어요', 'info');
    router.setParams({ open: undefined, buy: undefined });
  }, [params.open, loading, connectors]);

  async function fetchConnectors() {
    try {
      if (user?.role === 'connector') {
        // connector: 받은 요청 조회 (pending + approved). 같은 회원에 대한 중복 요청 행은 최신 것만 남긴다.
        const { data: dataRaw, error } = await supabase
          .from('hopeful_requests')
          .select('*')
          .eq('connector_id', user.id)
          .in('status', ['pending', 'approved'])
          .order('created_at', { ascending: false });

        if (error) throw error;

        const data = (dataRaw || []).filter(
          (req: any, index: number, arr: any[]) => arr.findIndex((r: any) => r.hopeful_id === req.hopeful_id) === index
        );

        // hopeful 정보 조회
        const hopefulIds = (data || []).map((req: any) => req.hopeful_id);
        const { data: hopefuls } = await supabase
          .from('users')
          .select('*')
          .in('id', hopefulIds);

        // 내 이용권(디파짓) 잔여 회차 조회 (회원 카드에 표시용)
        const { data: myPayments } = await supabase
          .from('payments')
          .select('hopeful_id, sessions_remaining')
          .eq('connector_id', user.id)
          .eq('status', 'paid')
          .in('hopeful_id', hopefulIds.length ? hopefulIds : ['00000000-0000-0000-0000-000000000000']);

        // 요청과 hopeful 정보를 합쳐서 표시
        const requests = (data || []).map((req: any) => {
          const hopeful = (hopefuls || []).find((h: any) => h.id === req.hopeful_id);
          const remainingCredit = (myPayments || [])
            .filter((p: any) => p.hopeful_id === req.hopeful_id)
            .reduce((sum: number, p: any) => sum + p.sessions_remaining, 0);
          return {
            id: req.hopeful_id,
            business_name: hopeful?.name || '사용자',
            verified: false,
            ...hopeful,
            request_id: req.id,
            request_status: req.status,
            remaining_credit: remainingCredit,
            joined_at: req.created_at,
          };
        });
        setAllRequests(requests);
        await fetchAllyMembers();
        setConnectors(requests.filter(r => r.request_status === 'pending'));
      } else {
        // hopeful: 다른 connector들 조회 (승인된 연결자만)
        const { data: conData, error: conError } = await supabase
          .from('connectors')
          .select('*')
          .eq('status', 'approved');

        if (conError) throw conError;

        // connector 이름 정보 조회
        const connectorIds = (conData || []).map((c: any) => c.id);
        const { data: connUsers } = await supabase
          .from('users')
          .select('id, name, role, withdrawn_at, suspended_at, photo_urls')
          .in('id', connectorIds);

        // 파트너 지표: 내 성별·나이 기준 '나와 비슷한 나이 이성 회원' 수 등
        // 서버가 내 성별·나이를 직접 읽어 5살 단위로 계산한다 (임의의 나이로 조회해 회원 나이를 알아내지 못하게)
        if (!statsLoadedRef.current) supabase.rpc('fn_partner_public_stats', { p_viewer_id: user!.id }).then(({ data: st, error: stErr }) => {
          statsLoadedRef.current = true;
          setPublicStats(stErr || !Array.isArray(st) ? null : Object.fromEntries(st.map((x: any) => [x.id, x])));
        });

        // 내 요청 상태 (승인됨 / 승인 대기)
        const { data: myRequests } = await supabase
          .from('hopeful_requests')
          .select('connector_id, status')
          .eq('hopeful_id', user!.id)
          .in('status', ['approved', 'pending']);

        // 내가 차단했거나 나를 차단한 파트너 (가입 관계가 남아 있지 않으면 목록에서 뺀다)
        const [{ data: iBlocked }, { data: blockedMe }] = await Promise.all([
          supabase.from('user_blocks').select('blocked_id').eq('blocker_id', user!.id),
          supabase.from('user_blocks').select('blocker_id').eq('blocked_id', user!.id),
        ]);
        const blockedIds = new Set<string>([...((iBlocked || []) as any[]).map((b) => b.blocked_id), ...((blockedMe || []) as any[]).map((b) => b.blocker_id)]);

        const approvedConnectorIds = (myRequests || []).filter((r: any) => r.status === 'approved').map((r: any) => r.connector_id);
        const pendingConnectorIds = (myRequests || []).filter((r: any) => r.status === 'pending').map((r: any) => r.connector_id);

        // 자신 제외 + 승인 여부 표시
        const filtered = (conData || []).map((conn: any) => {
          const connUser = (connUsers || []).find((u: any) => u.id === conn.id);
          return {
            ...conn,
            name: connUser?.name,
            partner_photo_urls: connUser?.photo_urls ?? [],
            is_approved: approvedConnectorIds.includes(conn.id),
            is_pending: pendingConnectorIds.includes(conn.id),
          };
        }).filter(conn => conn.id !== user?.id)
          // 탈퇴한 파트너는 목록에서 뺀다
          .filter((conn) => {
            const u = (connUsers || []).find((x: any) => x.id === conn.id);
            if (u?.withdrawn_at || u?.suspended_at) return false;
            if (blockedIds.has(conn.id) && !conn.is_approved && !conn.is_pending) return false;
            // 회원 화면으로 바꿔 쉬고 있는 파트너는 새로 가입받지 않는다 (이미 회원인 사람에게는 계속 보인다)
            return u?.role === 'connector' || conn.is_approved || conn.is_pending;
          });

        setConnectors(filtered);
        setReviewSummaries(await fetchReviewSummaries(filtered.map((c: any) => c.id)));
      }
    } catch (error) {
      console.error('Connectors error:', error);
    } finally {
      setLoading(false);
    }
  }

  async function fetchAllyMembers() {
    if (!user) return;
    const { data: allianceRows } = await supabase
      .from('connector_alliances')
      .select('connector_1_id, connector_2_id')
      .or(`connector_1_id.eq.${user.id},connector_2_id.eq.${user.id}`)
      .eq('status', 'ACTIVE');
    const allyIds = (allianceRows || []).map((a: any) => (a.connector_1_id === user.id ? a.connector_2_id : a.connector_1_id));
    if (allyIds.length === 0) {
      setAllyMembers([]);
      return;
    }

    const { data: reqRows } = await supabase
      .from('hopeful_requests')
      .select('hopeful_id, connector_id')
      .in('connector_id', allyIds)
      .eq('status', 'approved');
    // 같은 회원이 여러 번 요청했을 수 있으므로 회원 기준으로 하나만 남긴다
    const memberToConnector = new Map<string, string>();
    (reqRows || []).forEach((r: any) => {
      if (!memberToConnector.has(r.hopeful_id)) memberToConnector.set(r.hopeful_id, r.connector_id);
    });
    const memberIds = [...memberToConnector.keys()];
    if (memberIds.length === 0) {
      setAllyMembers([]);
      return;
    }

    // 지금 매칭을 제안할 수 있는지도 함께 본다: 쉬는 중 · 만남 중(진행 중인 소개) · 이용권 없음
    const [{ data: members }, { data: allyUsers }, { data: m1 }, { data: m2 }, { data: pays }, allyPaused] = await Promise.all([
      supabase
        .from('users')
        .select('id, name, gender, age, photo_urls, height, location, job, education, bio, religion, smoking, drinking, body_type, withdrawn_at, suspended_at')
        .in('id', memberIds),
      supabase.from('users').select('id, name').in('id', allyIds),
      supabase.from('match_requests').select('hopeful_1_id, hopeful_2_id, status, settlement_completed, closed_reason').in('hopeful_1_id', memberIds),
      supabase.from('match_requests').select('hopeful_1_id, hopeful_2_id, status, settlement_completed, closed_reason').in('hopeful_2_id', memberIds),
      supabase.from('payments').select('hopeful_id, connector_id, sessions_remaining').in('hopeful_id', memberIds).eq('status', 'paid').gt('sessions_remaining', 0),
      fetchPausedIds(memberIds).catch(() => new Set<string>()),
    ]);
    const busyIds = new Set<string>();
    for (const m of [...(m1 || []), ...(m2 || [])] as any[]) {
      if (m.status === 'rejected' || m.settlement_completed || m.closed_reason) continue;
      busyIds.add(m.hopeful_1_id); busyIds.add(m.hopeful_2_id);
    }
    const creditKey = new Set(((pays || []) as any[]).map((p) => `${p.hopeful_id}|${p.connector_id}`));
    const allyStatus = (id: string): string | null =>
      allyPaused.has(id) ? '쉬는 중' : busyIds.has(id) ? '만남 중' : !creditKey.has(`${id}|${memberToConnector.get(id)}`) ? '이용권 없음' : null;
    setAllyMembers(
      // 탈퇴·정지된 동맹 회원은 소개할 수 없으니 빼고 보여 준다 (홈의 '동맹 회원 n명'과 같은 기준)
      (members || []).filter((m: any) => !m.withdrawn_at && !m.suspended_at).map((m: any) => ({
        ...m,
        business_name: m.name,
        verified: false,
        ally_connector_id: memberToConnector.get(m.id),
        ally_connector_name: (allyUsers || []).find((u: any) => u.id === memberToConnector.get(m.id))?.name || '동맹 파트너',
        ally_block: allyStatus(m.id),
      }))
      // 지금 제안할 수 있는 회원을 위로
      .sort((a: any, b: any) => (a.ally_block ? 1 : 0) - (b.ally_block ? 1 : 0))
    );
  }

  // 파트너를 새로 열 때만 다시 불러온다 (같은 파트너의 요금만 바뀐 경우 고른 회차를 유지)
  const openedPartnerRef = useRef<string | null>(null);
  useEffect(() => {
    const id = selectedConnector?.id ?? null;
    openedPartnerRef.current = id;
    if (user?.role !== 'connector' && id) {
      // 늦게 도착한 이전 파트너의 응답이 지금 파트너 정보를 덮어쓰지 않도록 확인한다
      const stillOpen = () => openedPartnerRef.current === id;
      setReviews(null);
      fetchConnectorReviews(id).then((r) => stillOpen() && setReviews(r));
      // 회원 구성·실적: 지금 실제 회원 기준으로 서버에서 계산
      setOverview(null);
      setNetworkOverview(null);
      supabase
        .rpc('fn_partner_overview', { p_connector_id: id, p_include_allies: false })
        .then(({ data, error }) => {
          if (error) console.error('partner overview error:', error);
          if (stillOpen()) setOverview(error ? { error: true } : data);
        });
      supabase
        .rpc('fn_partner_overview', { p_connector_id: id, p_include_allies: true })
        .then(({ data, error }) => stillOpen() && setNetworkOverview(error ? { error: true } : data));
    }

    if (user?.role !== 'connector' && id && selectedConnector?.is_approved) {
      setSelectedPackage(PACKAGE_OPTIONS[0]);
      getCredit(user!.id, id).then(({ credit }) => stillOpenCredit(id) && setMyCredit(credit));
      getFreeCredit(user!.id, id).then((n) => stillOpenCredit(id) && setMyFree(n));
    } else {
      setMyCredit(0);
      setMyFree({ free: 0, total: 0 });
    }
    if (user?.role === 'connector' && id) { setFreeCount(1); fetchFreeGiven(user.id).then(setFreeGiven); }
  }, [selectedConnector?.id, selectedConnector?.is_approved]);
  const stillOpenCredit = (id: string) => openedPartnerRef.current === id;

  async function handleGrantFree(member: { id: string; name: string }) {
    if (!user || granting) return;
    const count = freeGiven?.canChooseCount ? freeCount : 1;
    const ok = await confirm({
      title: `${member.name}님에게 무료 이용권 ${count}회를 줄까요?`,
      message: '회원 1명당 한 번만 줄 수 있고, 되돌릴 수 없어요.\n이 이용권으로 성사된 만남은 정산금이 없어요.',
      confirmText: '선물하기',
    });
    if (!ok) return;
    setGranting(true);
    const r = await grantFreeCredit(user.id, member.id, count);
    setGranting(false);
    if (r === 'ok') toast.show(`${member.name}님에게 무료 이용권 ${count}회를 선물했어요`, 'success');
    else if (r === 'already') toast.show('이미 무료 이용권을 준 회원이에요', 'info');
    else if (r === 'not_member') toast.show('내 회원에게만 줄 수 있어요', 'error');
    else if (r === 'bad_count') toast.show('한 번에 5회까지 줄 수 있어요', 'error');
    else if (r === 'inactive') toast.show('이용이 정지되었거나 탈퇴한 회원이에요', 'error');
    else toast.show('선물하지 못했어요. 잠시 후 다시 시도해주세요', 'error');
    fetchFreeGiven(user.id).then(setFreeGiven);
    fetchConnectors();
  }

  // 첫 구매 전 결혼중개계약서 확인 (결혼중개업법 제10조)
  const [contractOpen, setContractOpen] = useState(false);
  async function handlePurchase() {
    if (!user || !selectedConnector || purchasingRef.current) return;
    if (!(await hasContract(user.id))) { setContractOpen(true); return; }
    await doPurchase();
  }
  async function agreeContractAndPurchase() {
    if (!user) return;
    await recordConsents(user.id, ['contract']);
    setContractOpen(false);
    await doPurchase();
  }

  async function doPurchase() {
    // 같은 화면에서 빠르게 두 번 눌러도 한 번만 결제되도록
    if (!user || !selectedConnector || purchasingRef.current) return;
    purchasingRef.current = true;
    setPurchasing(true);
    try {
      // 비용을 아직 정하지 않은 파트너(빈 값)는 -1로 보내 서버가 '비용 미정'으로 거절하게 한다 (무료 0원과 구분)
      const expected = isFreeFee(selectedConnector.fee_per_session) ? 0 : Number(selectedConnector.fee_per_session) > 0 ? Number(selectedConnector.fee_per_session) : -1;
      const result = await purchasePackage(user.id, selectedConnector.id, selectedPackage, expected);
      if (result.ok) {
        toast.show(isFreeFee(selectedConnector.fee_per_session) ? `✓ 무료 이용권 ${selectedPackage}회를 받았어요` : `✓ ${selectedPackage}회 이용권을 구매했습니다`, 'success');
        const { credit } = await getCredit(user.id, selectedConnector.id);
        setMyCredit(credit);
      } else if (result.reason === 'insufficient') {
        // 잔액이 모자라면 충전 화면으로 바로 보낸다 (막다른 길 방지)
        toast.show(`충전된 금액이 ${(result.total! - result.balance!).toLocaleString()}원 부족해요. 충전 후 다시 결제해주세요`, 'error');
        setSelectedConnector(null);
        router.push({ pathname: '/profile', params: { open: 'credits' } });
      } else if (result.reason === 'fee_changed') {
        setSelectedConnector({ ...selectedConnector, fee_per_session: result.fee });
        toast.show(`파트너가 1회 비용을 ${result.fee!.toLocaleString()}원으로 바꿨어요. 금액을 확인하고 다시 결제해주세요`, 'error');
      } else if (result.reason === 'no_fee') {
        toast.show('파트너가 아직 비용을 정하지 않았어요. 채팅으로 문의해주세요', 'error');
      } else if (result.reason === 'not_member') {
        toast.show('가입 승인을 받은 파트너의 이용권만 구매할 수 있어요', 'error');
      } else {
        toast.show('결제 중 오류가 발생했습니다. 잠시 후 다시 시도해주세요', 'error');
      }
    } finally {
      purchasingRef.current = false;
      setPurchasing(false);
    }
  }

  async function handleRequest() {
    if (!selectedConnector || !user) return;

    setRequesting(true);
    try {
      const result = await requestJoin(user, selectedConnector.id);
      if (result === 'pending' || result === 'approved') {
        toast.show(result === 'pending' ? '이미 요청을 보냈어요. 파트너의 승인을 기다리는 중이에요' : '이미 승인된 파트너입니다', 'info');
        setSelectedConnector(null);
        return;
      }
      if (result === 'inactive') {
        toast.show('계정 상태가 바뀌어 다시 로그인이 필요해요', 'info');
        await refreshUser(user.id);
        return;
      }
      if (result === 'error') throw new Error('request failed');
      if (result === 'unavailable' || result === 'blocked') {
        toast.show(result === 'blocked' ? '지금은 이 파트너에게 신청할 수 없어요' : '이 파트너는 지금 활동하지 않아요', 'info');
        setSelectedConnector(null);
        fetchConnectors();
        return;
      }
      toast.show('가입을 요청했어요. 파트너가 승인하면 알려드릴게요', 'success');
      setSelectedConnector(null);
    } catch (error) {
      console.error('Request error:', error);
      toast.show('가입요청을 보내지 못했어요. 잠시 후 다시 시도해주세요', 'error');
    } finally {
      setRequesting(false);
    }
  }

  async function handleApprove(requestId: string, hopefulId: string) {
    if (!user) return;
    setProcessingId(requestId);
    try {
      // 아직 대기 중인 신청만 승인한다 (그 사이 회원이 탈퇴했거나 다른 기기에서 이미 처리한 경우)
      const r = await approveJoin(requestId, hopefulId, { id: user.id, name: user.name });
      if (r === 'gone') {
        toast.show('이미 처리됐거나 탈퇴한 회원이에요', 'info');
      } else {
        toast.show('요청을 승인했습니다', 'success');
      }
      fetchConnectors();
    } catch (error) {
      console.error('Approve error:', error);
      toast.show('승인하지 못했어요. 잠시 후 다시 시도해주세요', 'error');
    } finally {
      setProcessingId(null);
    }
  }

  async function handleReject(requestId: string, hopefulId: string) {
    setProcessingId(requestId);
    try {
      // 대기 중인 신청만 거절한다 (다른 기기에서 이미 승인했거나 회원이 탈퇴한 경우 덮어쓰지 않게)
      const { data: updated, error } = await supabase
        .from('hopeful_requests')
        .update({ status: 'rejected' })
        .eq('id', requestId)
        .eq('status', 'pending')
        .select('id');

      if (error) throw error;
      if (!updated?.length) {
        toast.show('이미 처리됐거나 탈퇴한 회원이에요', 'info');
        fetchConnectors();
        return;
      }

      await createNotification({
        userId: hopefulId,
        type: 'signup_rejected',
        title: '가입 요청이 거절되었습니다',
        body: `${user?.name}님이 가입 요청을 거절했습니다`,
        route: '/connectors',
      });

      toast.show('요청을 거절했습니다', 'success');
      fetchConnectors();
    } catch (error) {
      console.error('Reject error:', error);
      toast.show('거절하지 못했어요. 잠시 후 다시 시도해주세요', 'error');
    } finally {
      setProcessingId(null);
    }
  }

  if (loading) {
    return <SkeletonScreen />;
  }

  // connector면 회원 관리 화면
  if (user?.role === 'connector') {
    const tabMembers = tabStatus === 'ally' ? allyMembers.filter((m: any) => !allyOf || m.ally_connector_id === allyOf) : allRequests.filter(r => r.request_status === tabStatus);
    const allyOfName = allyOf ? allyMembers.find((m: any) => m.ally_connector_id === allyOf)?.ally_connector_name : null;
    const waitDays = (m: any) => daysSince(lastIntro.get(m.id) || m.joined_at);
    const sortOn = tabStatus === 'approved' && tabMembers.length > 1;
    const displayRequests = tabMembers
      .filter((m: any) => memberFilter.passes(m, [], m.ally_connector_name, myNotes.get(m.id)))
      .sort((a: any, b: any) => !sortOn || memberSort === 'recent' ? 0
        : memberSort === 'wait' ? waitDays(b) - waitDays(a)
        : (b.remaining_credit || 0) - (a.remaining_credit || 0));
    const emptyText = {
      approved: '승인한 회원이 없습니다',
      pending: '대기 중인 요청이 없습니다',
      ally: '동맹 파트너의 회원이 없습니다.\n매칭 › 동맹에서 다른 파트너와 동맹을 맺어보세요.',
    }[tabStatus];

    return (
      <ScrollView style={styles.container} refreshControl={pullRefresh}>
        <View style={styles.header}>
          <View style={styles.headerRow}>
            <Text style={styles.title}>회원</Text>
            <NotificationBell />
          </View>
        </View>

        <View style={styles.subTabContainer}>
          {([
            ['approved', `내 회원 (${allRequests.filter(r => r.request_status === 'approved').length})`],
            ['pending', `대기중 (${allRequests.filter(r => r.request_status === 'pending').length})`],
            ['ally', `동맹 회원 (${allyMembers.length})`],
          ] as const).map(([key, label]) => (
            <TouchableOpacity
              key={key}
              onLayout={subTabSlide.onItemLayout(key)}
              style={[styles.subTab, tabStatus === key && styles.activeSubTab]}
              onPress={() => { setTabStatus(key); setAllyOf(null); }}
            >
              <Text style={[styles.subTabText, tabStatus === key && styles.activeSubTabText]}>{label}</Text>
            </TouchableOpacity>
          ))}
          <Animated.View pointerEvents="none" style={[styles.subTabLine, subTabSlide.indicatorStyle]} />
        </View>

        {/* 한 동맹 파트너의 회원만 보는 중: 위치를 알리고 전체로 바로 돌아갈 수 있게 */}
        {tabStatus === 'ally' && !!allyOf && (
          <TouchableOpacity style={styles.allyOfChip} onPress={() => setAllyOf(null)} accessibilityLabel="동맹 회원 전체 보기">
            <Text style={styles.allyOfChipText}>{allyOfName || '이 파트너'}님 회원만 보는 중 · 전체 보기 ✕</Text>
          </TouchableOpacity>
        )}

        {/* 내 회원에게 같은 안내를 한꺼번에 (회원 2명 이상일 때) */}
        {tabStatus === 'approved' && (
          <BulkMessageRow
            style={styles.bulkRow}
            members={tabMembers.filter((m: any) => !m.withdrawn_at && !m.suspended_at).map((m: any) => ({ id: m.id, name: m.business_name || m.name || '회원', sub: pausedIds.has(m.id) ? '쉬는 중' : m.location || '' }))}
          />
        )}

        {/* 매칭 탭과 같은 배치: 제목 줄 오른쪽에 필터, 아래 이름 검색 */}
        {tabMembers.length > 0 && (
          <View style={styles.filterWrap}>
            <View style={styles.listHead}>
              {/* 탭에 이미 인원수가 있어, 필터·검색으로 줄었을 때만 걸러진 인원을 보여준다 */}
              {displayRequests.length !== tabMembers.length ? (
                <Text style={styles.listHeadTitle} numberOfLines={1}>
                  {{ approved: '내 회원', pending: '가입 신청', ally: '동맹 파트너의 회원' }[tabStatus]} {displayRequests.length}명
                </Text>
              ) : <View style={{ flex: 1 }} />}
              {memberFilter.renderToggle()}
            </View>
            {memberFilter.render(tabMembers, false, tabStatus === 'ally' ? '회원·파트너 이름으로 찾기' : ' 이름·메모 내용으로 찾기')}
            {sortOn && (
              <View style={styles.sortRow}>
                {([['recent', '최근 가입 순'], ['wait', '오래 기다린 순'], ['credit', '이용권 남은 순']] as const).map(([k, label]) => (
                  <TouchableOpacity key={k} onPress={() => setMemberSort(k)} hitSlop={6} accessibilityLabel={`정렬 ${label}`}>
                    <Text style={[styles.sortT, memberSort === k && styles.sortTOn]}>{memberSort === k ? '✓ ' : ''}{label}</Text>
                  </TouchableOpacity>
                ))}
              </View>
            )}
          </View>
        )}

        {displayRequests.length === 0 ? (
          <View style={styles.emptyTab}>
            {tabMembers.length === 0 && tabStatus !== 'ally' ? (
              // 회원이 없을 때: 홍보로 회원을 모으도록 바로 초대장 보내기
              <View style={styles.emptyInvite}>
                <Text style={styles.emptyInviteT}>{tabStatus === 'approved' ? '아직 내 회원이 없어요' : '아직 가입 신청이 없어요'}</Text>
                {introWritten === false ? (
                  <>
                    <Text style={styles.emptyInviteS}>먼저 파트너 소개를 써 주세요.{'\n'}회원이 보고 가입을 정하는 글이에요.</Text>
                    <TouchableOpacity style={styles.emptyInviteBtn} onPress={() => router.push({ pathname: '/profile', params: { open: 'career' } })} accessibilityLabel="파트너 소개 쓰기">
                      <IconText name="create-outline" text="파트너 소개 쓰기" style={styles.emptyInviteBtnT} />
                    </TouchableOpacity>
                  </>
                ) : (
                  <>
                    <Text style={styles.emptyInviteS}>홍보를 통해 회원을 모집해 보아요.{'\n'}초대 링크로 가입하면 나에게 바로 연결돼요.</Text>
                    <TouchableOpacity style={styles.emptyInviteBtn} onPress={() => setShowInvite(true)} accessibilityLabel="초대장 보내기">
                      <IconText name="mail-outline" text="초대장 보내기" style={styles.emptyInviteBtnT} />
                    </TouchableOpacity>
                  </>
                )}
              </View>
            ) : (
              <Text style={[styles.placeholderText, { textAlign: 'center', lineHeight: 20 }]}>
                {tabMembers.length > 0 ? '조건에 맞는 회원이 없습니다' : emptyText}
              </Text>
            )}
          </View>
        ) : (
          <FlatList
            data={displayRequests}
            keyExtractor={(item, index) => item.request_id || `${item.id}-${index}`}
            renderItem={({ item }) => (
              <View style={styles.card} {...flipProps('members', item.request_id || item.id)}>
                <TouchableOpacity style={{flex: 1}} onPress={() => setSelectedConnector(item)} activeOpacity={0.7}>
                  <View style={styles.connTop}>
                    <Avatar photoUrls={item.photo_urls} size={44} />
                    <View style={styles.connInfo}>
                      <Text style={styles.name}>
                        {item.business_name}
                        {!!(item as any).suspended_at && <Text style={styles.suspendedTag}>  이용 정지</Text>}
                        {tabStatus !== 'pending' && verifiedIds.has(item.id) && <Text style={styles.verifiedTag}>  ✓ 확인</Text>}
                        {tabStatus !== 'pending' && pausedIds.has(item.id) && <Text style={styles.pausedTag}>  쉬는 중</Text>}
                      </Text>
                      <Text style={styles.desc}>
                        {tabStatus === 'ally'
                          ? [item.ally_connector_name + ' 소속', item.gender === 'M' ? '남' : item.gender === 'F' ? '여' : null, item.age && `${item.age}세`, item.location].filter(Boolean).join(' · ')
                          : [item.gender === 'M' ? '남' : item.gender === 'F' ? '여' : null, item.age && `${item.age}세`, item.location,
                              sortOn && memberSort === 'wait' && (lastIntro.has(item.id) ? `마지막 소개 ${waitDays(item)}일 전` : `가입 ${waitDays(item)}일째 소개 없음`)].filter(Boolean).join(' · ')}
                      </Text>
                    </View>
                    {tabStatus !== 'ally' && (
                      <View style={styles.creditPill}>
                        <Text style={styles.creditPillText}>남은 이용권 {item.remaining_credit || 0}회</Text>
                      </View>
                    )}
                  </View>
                </TouchableOpacity>
                {tabStatus === 'pending' && (
                  <View style={styles.meta}>
                    <TouchableOpacity
                      style={[styles.approveBtn, processingId === item.request_id && styles.buttonDisabled]}
                      onPress={() => handleApprove(item.request_id, item.id)}
                      disabled={processingId !== null}
                    >
                      <Text style={styles.approveBtnText}>{processingId === item.request_id ? '처리 중...' : '승인'}</Text>
                    </TouchableOpacity>
                    <TouchableOpacity
                      style={[styles.rejectBtn, processingId === item.request_id && styles.buttonDisabled]}
                      onPress={() => handleReject(item.request_id, item.id)}
                      disabled={processingId !== null}
                    >
                      <Text style={styles.rejectBtnText}>{processingId === item.request_id ? '처리 중...' : '거절'}</Text>
                    </TouchableOpacity>
                  </View>
                )}
                {tabStatus === 'ally' && !!item.ally_connector_id && (
                  <View style={styles.meta}>
                    {/* 이 동맹 회원을 골라 둔 채 매칭 제안 화면을 연다: 내 회원 한 명만 고르면 된다 */}
                    {item.ally_block ? (
                      // 지금은 제안할 수 없는 회원: 이유를 보여 주고 버튼은 흐리게 (누르면 한 번 더 알려 줌)
                      <TouchableOpacity
                        style={[styles.allyProposeBtn, styles.allyProposeBtnOff]}
                        onPress={() => toast.show(item.ally_block === '이용권 없음' ? '이용권이 없는 회원이에요. 담당 파트너에게 채팅으로 물어보세요' : item.ally_block === '만남 중' ? '다른 소개가 진행 중인 회원이에요. 끝나면 제안할 수 있어요' : '소개를 잠시 쉬고 있는 회원이에요', 'info')}
                        accessibilityLabel={`${item.name} ${item.ally_block}`}
                      >
                        <Text style={styles.allyProposeBtnOffT}>{item.ally_block}</Text>
                      </TouchableOpacity>
                    ) : (
                      <TouchableOpacity
                        style={styles.allyProposeBtn}
                        onPress={() => router.push({ pathname: '/matching', params: { pick: item.id, pickFrom: item.ally_connector_id } })}
                        accessibilityLabel={`${item.name} 회원으로 매칭 제안`}
                      >
                        <IconText name="heart-outline" text="매칭 제안" style={styles.allyProposeBtnText} />
                      </TouchableOpacity>
                    )}
                    <TouchableOpacity
                      style={styles.chatShortcutBtn}
                      onPress={() => router.push({ pathname: '/chat', params: { with: item.ally_connector_id, name: item.ally_connector_name } })}
                      accessibilityLabel={`${item.ally_connector_name} 파트너와 채팅`}
                    >
                      <IconText name="chatbubble-outline" text="파트너 채팅" style={styles.chatShortcutBtnText} />
                    </TouchableOpacity>
                  </View>
                )}
                {tabStatus === 'approved' && (
                  <View style={styles.meta}>
                    {/* '내 회원' 탭이라 '승인됨' 표시는 두지 않는다 */}
                    <View />
                    <TouchableOpacity
                      style={styles.chatShortcutBtn}
                      onPress={() => router.push({ pathname: '/chat', params: { with: item.id, name: item.business_name } })}
                    >
                      <IconText name="chatbubble-outline" text="채팅" style={styles.chatShortcutBtnText} />
                    </TouchableOpacity>
                  </View>
                )}
              </View>
            )}
            scrollEnabled={false}
            contentContainerStyle={styles.list}
          />
        )}

        {/* Connector 바텀시트 */}
        {selectedConnector && user?.role === 'connector' && (
          <BottomSheet push visible onClose={() => setSelectedConnector(null)} title="회원 프로필">
                <View>
                  {selectedConnector && <MemberProfileView member={selectedConnector} showBirthDate verified={tabStatus === 'pending' ? undefined : verifiedIds.has(selectedConnector.id)} />}
                  {(tabStatus === 'approved' || tabStatus === 'ally') && pausedIds.has(selectedConnector.id) && (
                    <IconText name="pause-circle-outline" style={styles.pausedNote}>회원이 소개를 잠시 쉬고 있어요. 다시 시작하면 매칭을 제안할 수 있어요</IconText>
                  )}
                  {(tabStatus === 'approved' || (tabStatus === 'ally' && !!selectedConnector?.ally_connector_id)) && !pausedIds.has(selectedConnector.id) && (
                    <TouchableOpacity
                      style={styles.proposeBtn}
                      onPress={() => {
                        const c = selectedConnector;
                        setSelectedConnector(null);
                        router.push({ pathname: '/matching', params: { pick: c.id, pickFrom: tabStatus === 'ally' ? c.ally_connector_id : user!.id } });
                      }}
                      accessibilityLabel="이 회원으로 매칭 제안하기"
                    >
                      <Text style={styles.proposeBtnText}>이 회원으로 매칭 제안하기</Text>
                    </TouchableOpacity>
                  )}
                  {tabStatus === 'approved' && user && !pausedIds.has(selectedConnector.id) && (
                    <ProfileFillRequest member={selectedConnector as any} partnerName={user.name} />
                  )}
                  {tabStatus === 'approved' && user && (
                    <PartnerMemberNote
                      connectorId={user.id}
                      memberId={selectedConnector.id}
                      onCheckedChange={(on) => setVerifiedIds((prev) => { const n = new Set(prev); if (on) n.add(selectedConnector.id); else n.delete(selectedConnector.id); return n; })}
                    />
                  )}
                  {tabStatus === 'ally' && !!selectedConnector?.ally_connector_id && (
                    <TouchableOpacity
                      style={styles.allyChatBtn}
                      onPress={() => {
                        const c = selectedConnector;
                        setSelectedConnector(null);
                        router.push({ pathname: '/chat', params: { with: c.ally_connector_id, name: c.ally_connector_name } });
                      }}
                      accessibilityLabel="담당 파트너와 채팅"
                    >
                      <IconText name="chatbubble-outline" text={`담당 파트너(${selectedConnector.ally_connector_name})와 채팅`} style={styles.allyChatBtnText} />
                    </TouchableOpacity>
                  )}
                  {tabStatus === 'approved' && freeGiven && (
                    freeGiven.given.has(selectedConnector.id) ? (
                      <IconText name="gift-outline" style={styles.freeGiven}>무료 이용권 {freeGiven.given.get(selectedConnector.id)}회를 선물했어요</IconText>
                    ) : (
                      <View style={styles.freeBox}>
                        <IconText name="gift-outline" style={styles.freeTitle}>무료 이용권 선물</IconText>
                        {freeGiven.canChooseCount && (
                          <View style={styles.freeChips}>
                            {FREE_COUNT_OPTIONS.map((n) => (
                              <TouchableOpacity
                                key={n}
                                style={[styles.freeChip, freeCount === n && styles.freeChipOn]}
                                onPress={() => setFreeCount(n)}
                                accessibilityLabel={`무료 이용권 ${n}회`}
                                accessibilityState={{ selected: freeCount === n }}
                              >
                                <Text style={[styles.freeChipText, freeCount === n && styles.freeChipTextOn]}>{n}회</Text>
                              </TouchableOpacity>
                            ))}
                          </View>
                        )}
                        <TouchableOpacity
                          style={[styles.freeBtn, granting && styles.buttonDisabled]}
                          onPress={() => handleGrantFree({ id: selectedConnector.id, name: selectedConnector.business_name || selectedConnector.name || '회원' })}
                          disabled={granting}
                          accessibilityLabel={`무료 이용권 ${freeGiven.canChooseCount ? freeCount : 1}회 주기`}
                        >
                          {granting ? <ActivityIndicator color="#5B21FF" /> : <Text style={styles.freeBtnText}>무료 이용권 {freeGiven.canChooseCount ? freeCount : 1}회 주기</Text>}
                        </TouchableOpacity>
                        <Text style={styles.freeBtnSub}>회원 1명당 한 번 · 이 이용권으로 성사된 만남은 정산금 없음</Text>
                      </View>
                    )
                  )}
                </View>
          </BottomSheet>
        )}

        <InviteSheet visible={showInvite} onClose={() => setShowInvite(false)} partnerName={user.name} />
      </ScrollView>
    );
  }

  // 회원 구성 그래프 (내 회원 / 동맹 포함 공용)
  const query = search.trim();
  const feeOk = (fee?: number | null) => {
    const f = fee || 0;
    if (pfFee === 'all') return true;
    if (pfFee === 'u3') return isFreeFee(fee) || (f > 0 && f <= 30000); // 무료 파트너도 '3만원 이하'에
    if (pfFee === '3to5') return f > 30000 && f <= 50000;
    if (pfFee === '5to10') return f > 50000 && f <= 100000;
    return f > 100000;
  };
  const visiblePartners = connectors.filter((c) => {
    if (query && ![c.business_name, formatRegions(c.main_region), partnerIntro(c)].some((v) => v?.includes(query))) return false;
    if (pfRegions.length && !pfRegions.some((r) => formatRegions(c.main_region)?.includes(r))) return false;
    if (!feeOk(c.fee_per_session)) return false;
    const st = publicStats?.[c.id];
    // 지표를 못 불러왔으면 이 두 조건은 적용하지 않는다 (칩도 숨겨져 있으므로)
    if (publicStats && pfNear && !(st && !st.near_few)) return false;
    if (publicStats && pfActive && !(st && st.recent > 0)) return false;
    return true;
  });
  const pfCount = pfRegions.length + (pfFee !== 'all' ? 1 : 0) + (publicStats && pfNear ? 1 : 0) + (publicStats && pfActive ? 1 : 0);
  const pfReset = () => { setPfRegions([]); setPfFee('all'); setPfNear(false); setPfActive(false); };
  const pfChip = (label: string, on: boolean, onPress: () => void) => (
    <TouchableOpacity key={label} style={[styles.pfChip, on && styles.pfChipOn]} onPress={onPress} accessibilityLabel={`필터 ${label}`} accessibilityState={{ selected: on }}>
      <Text style={[styles.pfChipText, on && styles.pfChipTextOn]}>{label}</Text>
    </TouchableOpacity>
  );


  // 이용권 구매 칸 (파트너 정보 시트 안. 구매하러 들어온 경우 맨 위에)
  const purchaseBlock = selectedConnector ? (
    <>
                        {!buyFirst && <Text style={styles.modalSectionTitle}>이용권 구매</Text>}
                        <View style={styles.infoRow}>
                          <Text style={styles.infoLabel}>사용할 수 있는 이용권</Text>
                          <Text style={styles.infoValue}>{myCredit}회{freeWithinAvailable(myFree.free, myFree.total, myCredit) > 0 ? ` (무료 ${freeWithinAvailable(myFree.free, myFree.total, myCredit)}회 포함)` : ''}</Text>
                        </View>

                        <View style={styles.buttonGroup}>
                          {PACKAGE_OPTIONS.map((count) => (
                            <TouchableOpacity
                              key={count}
                              style={[styles.optionBtn, selectedPackage === count && styles.optionBtnSelected]}
                              onPress={() => setSelectedPackage(count)}
                            >
                              <Text style={[styles.optionBtnText, selectedPackage === count && styles.optionBtnTextSelected]}>
                                {count}회
                              </Text>
                            </TouchableOpacity>
                          ))}
                        </View>

                        <Text style={styles.packagePrice}>
                          {isFreeFee(selectedConnector.fee_per_session) ? '무료' : `${((selectedConnector.fee_per_session || 0) * selectedPackage).toLocaleString()}원`}
                        </Text>

                        <TouchableOpacity
                          style={[styles.contactBtn, purchasing && styles.buttonDisabled]}
                          onPress={handlePurchase}
                          disabled={purchasing}
                        >
                          <Text style={styles.contactBtnText}>{isFreeFee(selectedConnector.fee_per_session) ? (purchasing ? '받는 중...' : '무료 이용권 받기') : purchasing ? '결제 중...' : '결제하기'}</Text>
                        </TouchableOpacity>
    </>
  ) : null;
  return (
    <View style={styles.container}>
      <View style={styles.header}>
        <View style={styles.headerRow}>
          <Text style={styles.title}>매칭 파트너</Text>
          <NotificationBell />
        </View>
        <View style={styles.pfTop}>
          <View style={[styles.searchBar, { flex: 1 }]}>
            <SearchInput
              style={styles.searchInput}
              placeholder="회사명, 지역, 서비스로 찾기"
              placeholderTextColor="#98959E"
              value={search}
              onChangeText={setSearch}
            />
          </View>
          <TouchableOpacity
            style={[styles.pfToggle, (pfOpen || pfCount > 0) && styles.pfToggleOn]}
            onPress={() => setPfOpen((v) => !v)}
            accessibilityLabel="파트너 필터"
          >
            <Text style={[styles.pfToggleText, (pfOpen || pfCount > 0) && styles.pfToggleTextOn]}>
              필터{pfCount > 0 ? ` ${pfCount}` : ''} <Chevron dir={pfOpen ? 'up' : 'down'} size={16} />
            </Text>
          </TouchableOpacity>
        </View>
        {pfOpen && (
          <View style={styles.pfBox}>
            <Text style={styles.pfLabel}>소개 지역</Text>
            <View style={styles.pfRow}>
              {PF_REGIONS.map((r) => pfChip(r, pfRegions.includes(r), () => setPfRegions((prev) => (prev.includes(r) ? prev.filter((x) => x !== r) : [...prev, r]))))}
            </View>
            <Text style={styles.pfLabel}>1회 소개 비용</Text>
            <View style={styles.pfRow}>
              {([['all', '전체'], ['u3', '3만원 이하'], ['3to5', '3~5만원'], ['5to10', '5~10만원'], ['o10', '10만원 초과']] as const).map(([k, l]) => pfChip(l, pfFee === k, () => setPfFee(k)))}
            </View>
            {!!publicStats && (
              <>
                <Text style={styles.pfLabel}>이런 파트너만</Text>
                <View style={styles.pfRow}>
                  {pfChip('비슷한연령 5명 이상', pfNear, () => setPfNear((v) => !v))}
                  {pfChip('최근활동', pfActive, () => setPfActive((v) => !v))}
                </View>
              </>
            )}
            {pfCount > 0 && (
              <TouchableOpacity onPress={pfReset} style={styles.pfReset}>
                <Text style={styles.pfResetText}>필터 초기화</Text>
              </TouchableOpacity>
            )}
          </View>
        )}
      </View>

      <FlatList
        data={visiblePartners}
        ListEmptyComponent={
          <View style={styles.emptyTab}>
            <Text style={styles.placeholderText}>{search || pfCount > 0 ? '조건에 맞는 파트너가 없어요' : '아직 등록된 파트너가 없습니다'}</Text>
          </View>
        }
        keyExtractor={(item) => item.id}
        refreshControl={pullRefresh}
        renderItem={({ item }) => (
          <TouchableOpacity
            style={[styles.card, item.is_approved && styles.approvedCard]}
            onPress={() => setSelectedConnector(item)}
          >
            <View style={styles.connTop}>
              <View style={styles.avatar}>
                <Icon name="briefcase-outline" size={22} color="#5B21FF" />
              </View>
              <View style={styles.connInfo}>
                <View style={styles.nameRow}>
                  <Text style={styles.name}>{item.business_name}</Text>
                  {item.verified && <View style={styles.badge}><Text style={styles.badgeText}>인증</Text></View>}
                  {item.is_approved && <View style={styles.approvedBadge}><Text style={styles.approvedBadgeText}>내 파트너</Text></View>}
                </View>
              </View>
            </View>
            {/* 고르는 데 필요한 지표: 나와 맞는 이성 · 최근 소개 활동 · 별점 */}
            {!!publicStats?.[item.id] && (
              <Text style={styles.statsLine} numberOfLines={2}>
                {[
                  publicStats[item.id].near_few ? '비슷한연령 5명 미만' : `비슷한연령 ${publicStats[item.id].near}명`,
                  `최근활동 ${publicStats[item.id].recent}건`,
                  reviewSummaries[item.id] && `★ ${reviewSummaries[item.id].avg.toFixed(1)}`,
                ].filter(Boolean).join(' · ')}
              </Text>
            )}
            <View style={styles.meta}>
              <Text style={styles.price}>{isFreeFee(item.fee_per_session) ? '무료' : item.fee_per_session ? `${item.fee_per_session.toLocaleString()}원 / 건` : '-'}</Text>
              {!publicStats?.[item.id] && !!reviewSummaries[item.id] && (
                <Text style={styles.reviewScore}>★ {reviewSummaries[item.id].avg.toFixed(1)} ({reviewSummaries[item.id].count})</Text>
              )}
              {!!item.main_region && <Text style={styles.rating}>{formatRegions(item.main_region)}</Text>}
            </View>
          </TouchableOpacity>
        )}
        contentContainerStyle={styles.list}
      />

      <BottomSheet
        push={!buyFirst}
        visible={selectedConnector !== null}
        onClose={() => { setSelectedConnector(null); setBuyFirst(false); }}
        title={buyFirst ? '이용권 구매' : '파트너 정보'}
        footer={selectedConnector && !selectedConnector.is_approved ? (
          // 아직 이 파트너 회원이 아니면, 스크롤하지 않아도 다음 단계가 보이게 아래에 고정한다
          <View>
            <Text style={styles.joinGuide}>
              신청 → 파트너 승인 → 이용권 구매 후 소개가 시작돼요
            </Text>
            <TouchableOpacity
              style={[styles.contactBtn, { marginTop: 0, marginBottom: 0 }, (requesting || selectedConnector.is_pending) && styles.buttonDisabled]}
              onPress={handleRequest}
              disabled={requesting || selectedConnector.is_pending}
              accessibilityLabel="이 파트너에게 가입 신청하기"
            >
              {requesting ? (
                <ActivityIndicator color="#fff" />
              ) : (
                <Text style={styles.contactBtnText}>
                  {selectedConnector.is_pending ? '신청 완료 · 승인을 기다리는 중' : '이 파트너에게 가입 신청하기'}
                </Text>
              )}
            </TouchableOpacity>
          </View>
        ) : undefined}
      >
            <View>
              {selectedConnector && (
                <>
                  <>
                    {/* 신청을 보낸 상태 (초대 링크로 가입하면 자동으로 신청된다): 지금 어디까지 왔는지 맨 위에 알려준다 */}
                    {selectedConnector.is_pending && (
                      <View style={styles.pendingBanner}>
                        <Text style={styles.pendingBannerTitle}>✓ 이 파트너에게 가입 신청을 보냈어요</Text>
                        <Text style={styles.pendingBannerBody}>파트너가 승인하면 알림으로 알려드려요. 승인 후 이용권을 사면 소개가 시작돼요.</Text>
                      </View>
                    )}
                    <View style={styles.modalHeader}>
                      <Avatar photoUrls={selectedConnector.partner_photo_urls} size={80} />
                      <Text style={styles.modalTitle}>{selectedConnector.business_name}</Text>
                      <Text style={styles.partnerSub}>
                        {[selectedConnector.name && `${selectedConnector.name} 파트너`, selectedConnector.verified && '✓ 인증'].filter(Boolean).join(' · ')}
                      </Text>
                    </View>

                    {buyFirst && selectedConnector.is_approved && <View style={styles.modalSection}>{purchaseBlock}</View>}

                    <View style={styles.modalSection}>
                      <Text style={styles.modalSectionTitle}>파트너 소개</Text>
                      {selectedConnector.career || partnerIntro(selectedConnector) ? (
                        <>
                          {!!selectedConnector.career && <Text style={styles.careerText}>경력 · {publicText(selectedConnector.career)}</Text>}
                          {!!partnerIntro(selectedConnector) && <Text style={styles.bioText}>{publicText(partnerIntro(selectedConnector))}</Text>}
                        </>
                      ) : (
                        <Text style={styles.bioText}>아직 소개를 작성하지 않았어요. 궁금한 점은 채팅으로 물어보세요.</Text>
                      )}
                    </View>

                    <View style={styles.modalSection}>
                      <Text style={styles.modalSectionTitle}>기본정보</Text>
                      <View style={styles.infoRow}>
                        <Text style={styles.infoLabel}>소개 지역</Text>
                        <Text style={styles.infoValue}>{formatRegions(selectedConnector.main_region) || '-'}</Text>
                      </View>
                      <View style={styles.infoRow}>
                        <Text style={styles.infoLabel}>1회 소개 비용</Text>
                        <Text style={styles.infoValue}>{feeText(selectedConnector.fee_per_session) ?? '-'}</Text>
                      </View>
                      {publicStats?.[selectedConnector.id] ? (() => {
                        const st = publicStats[selectedConnector.id];
                        return (
                          <>
                            <View style={styles.infoRow}>
                              <Text style={styles.infoLabel}>비슷한연령 이성 회원</Text>
                              <Text style={styles.infoValue}>{st.near_few ? '5명 미만' : `${st.near}명`}</Text>
                            </View>
                            <View style={styles.infoRow}>
                              <Text style={styles.infoLabel}>최근활동</Text>
                              <Text style={styles.infoValue}>{st.recent}건</Text>
                            </View>
                            <View style={styles.infoRow}>
                              <Text style={styles.infoLabel}>애프터 성사</Text>
                              <Text style={styles.infoValue}>
                                {st.settled >= AFTER_RATE_MIN ? `만남 ${st.settled}건 중 ${st.mutual}건` : `만남 ${st.settled}건 · ${AFTER_RATE_MIN}건부터 보여드려요`}
                              </Text>
                            </View>
                            <Text style={styles.statsHint}>비슷한연령은 내 나이 앞뒤 약 5살 이성 회원 수로 동맹 파트너 회원도 포함해요. 최근활동은 최근 한 달 소개 건수예요. 애프터 성사 비율은 만남이 {AFTER_RATE_MIN}건 이상 쌓이면 보여드려요.</Text>
                          </>
                        );
                      })() : (
                        <>
                          <View style={styles.infoRow}>
                            <Text style={styles.infoLabel}>성사된 만남</Text>
                            <Text style={styles.infoValue}>{overview && !overview.error ? `${overview.settled}건` : '-'}</Text>
                          </View>
                          <View style={styles.infoRow}>
                            <Text style={styles.infoLabel}>애프터로 이어진 만남</Text>
                            <Text style={styles.infoValue}>{overview && !overview.error ? `${overview.mutual}건` : '-'}</Text>
                          </View>
                        </>
                      )}
                      {!!coupleCount && (
                        <View style={styles.infoRow}>
                          <Text style={styles.infoLabel}>커플 성사</Text>
                          <IconText name="heart-outline" style={[styles.infoValue, { color: '#5B21FF' }]}>{coupleCount}쌍</IconText>
                        </View>
                      )}
                    </View>

                    <View style={styles.modalSection}>
                      <Text style={styles.modalSectionTitle}>회원 구성</Text>
                      {overview === null ? (
                        <ActivityIndicator color="#5B21FF" />
                      ) : overview.error ? (
                        <Text style={styles.bioText}>회원 구성을 불러오지 못했어요</Text>
                      ) : (
                        <PartnerComposition ov={overview} />
                      )}
                    </View>

                    {/* 동맹 매칭으로 동맹 파트너의 회원과도 만날 수 있다 */}
                    {networkOverview && !networkOverview.error && networkOverview.ally_count > 0 && (
                      <View style={styles.modalSection}>
                        <Text style={styles.modalSectionTitle}>동맹 포함 회원 구성</Text>
                        <Text style={styles.distHint}>
                          동맹 파트너 {networkOverview.ally_count}곳의 회원까지 포함해요. 동맹 매칭으로 이 회원들과도 만날 수 있어요.
                        </Text>
                        <PartnerComposition ov={networkOverview} />
                      </View>
                    )}


                    <View style={styles.modalSection}>
                      <Text style={styles.modalSectionTitle}>후기</Text>
                      <ReviewList reviews={reviews} />
                    </View>

                    {selectedConnector.is_approved ? (
                      <View style={styles.modalSection}>
                        <TouchableOpacity
                          style={styles.chatShortcutBtnWide}
                          onPress={() => {
                            setSelectedConnector(null);
                            router.push({ pathname: '/chat', params: { with: selectedConnector.id, name: selectedConnector.business_name } });
                          }}
                        >
                          <IconText name="chatbubble-outline" text="채팅하기" style={styles.chatShortcutBtnWideText} />
                        </TouchableOpacity>

                        {!buyFirst && purchaseBlock}
                      </View>
                    ) : (
                      <View>
                        {/* 가입 전에 궁금한 점을 먼저 물어볼 수 있다 (보조 버튼) */}
                        <TouchableOpacity
                          style={styles.chatShortcutBtnWide}
                          onPress={() => {
                            setSelectedConnector(null);
                            router.push({ pathname: '/chat', params: { with: selectedConnector.id, name: selectedConnector.business_name } });
                          }}
                        >
                          <IconText name="chatbubble-outline" text="궁금한 점 채팅으로 물어보기" style={styles.chatShortcutBtnWideText} />
                        </TouchableOpacity>
                      </View>
                    )}
                  </>
              </>
            )}
            {selectedConnector && (
              <SafetyActions
                targetId={selectedConnector.id}
                targetName={selectedConnector.business_name || selectedConnector.name || '파트너'}
                context="partner"
                // 차단(·가입 해지) 뒤에는 시트를 닫고 목록을 바로 새로 불러온다 ('내 파트너' 표시가 남지 않게)
                onBlocked={() => { setSelectedConnector(null); fetchConnectors(); }}
              />
            )}
            </View>
      </BottomSheet>
      <ContractSheet
        visible={contractOpen}
        onClose={() => setContractOpen(false)}
        info={{ partnerName: selectedConnector?.business_name || selectedConnector?.name, fee: isFreeFee(selectedConnector?.fee_per_session) ? 0 : selectedConnector?.fee_per_session || undefined, count: selectedPackage }}
        onAgree={agreeContractAndPurchase}
        busy={purchasing}
      />
    </View>
  );
}

const styles = StyleSheet.create({
  allyProposeBtnOff: { borderColor: '#E4E1EA', backgroundColor: '#F7F6F9' },
  allyProposeBtnOffT: { fontSize: 13, fontWeight: '600', color: '#8F8C95' },
  allyOfChip: { alignSelf: 'flex-start', marginHorizontal: 20, marginTop: 10, backgroundColor: '#F1ECFF', borderRadius: 14, paddingHorizontal: 12, paddingVertical: 6 },
  allyOfChipText: { fontSize: 13, fontWeight: '600', color: '#5B21FF' },
  // 목록마다 반복되는 버튼이라 꽉 찬 강조색 대신 테두리로 (화면의 주요 액션처럼 보이지 않게)
  allyProposeBtn: { borderWidth: 1, borderColor: '#5B21FF', backgroundColor: '#fff', borderRadius: 8, paddingHorizontal: 12, paddingVertical: 7 },
  allyProposeBtnText: { fontSize: 13, fontWeight: '700', color: '#5B21FF' },
  pendingBanner: { backgroundColor: '#F1ECFF', borderRadius: 12, padding: 14, marginBottom: 12 },
  pendingBannerTitle: { fontSize: 14, fontWeight: '700', color: '#5B21FF', marginBottom: 4 },
  pendingBannerBody: { fontSize: 13, color: '#54515A', lineHeight: 19 },
  joinGuide: { fontSize: 12, color: '#65626B', textAlign: 'center', marginBottom: 10 },
  proposeBtn: { marginTop: 16, minHeight: 50, borderRadius: 12, backgroundColor: '#5B21FF', alignItems: 'center', justifyContent: 'center' },
  proposeBtnText: { color: '#fff', fontSize: 16, fontWeight: '700' },
  allyChatBtn: { marginTop: 10, minHeight: 48, borderRadius: 12, borderWidth: 1, borderColor: '#5B21FF', backgroundColor: '#fff', alignItems: 'center', justifyContent: 'center' },
  allyChatBtnText: { color: '#5B21FF', fontSize: 15, fontWeight: '700' },
  freeBox: { marginTop: 16, padding: 14, borderRadius: 14, backgroundColor: '#F7F5FA' },
  freeTitle: { fontSize: 15, fontWeight: '700', color: '#18151E' },
  freeChips: { flexDirection: 'row', gap: 8, marginTop: 12 },
  freeChip: { flex: 1, minHeight: 44, borderRadius: 10, borderWidth: 1, borderColor: '#E1DEE7', backgroundColor: '#fff', alignItems: 'center', justifyContent: 'center' },
  freeChipOn: { borderColor: '#5B21FF', backgroundColor: '#F4F1FF' },
  freeChipText: { fontSize: 15, color: '#54515A' },
  freeChipTextOn: { color: '#5B21FF', fontWeight: '700' },
  freeBtn: { borderWidth: 1, borderColor: '#5B21FF', backgroundColor: '#fff', borderRadius: 12, minHeight: 48, paddingHorizontal: 14, alignItems: 'center', justifyContent: 'center', marginTop: 12 },
  freeBtnText: { fontSize: 15, fontWeight: '700', color: '#5B21FF' },
  freeBtnSub: { fontSize: 12, color: '#6E6A75', marginTop: 8, textAlign: 'center' },
  freeGiven: { fontSize: 13, color: '#6E6A75', textAlign: 'center', marginTop: 16 },
  pausedTag: { fontSize: 12, fontWeight: '600', color: '#736F7A' },
  pausedNote: { fontSize: 13, color: '#65626B', backgroundColor: '#F8F7FA', borderRadius: 10, padding: 12, marginTop: 16, lineHeight: 19 },
  verifiedTag: { fontSize: 12, fontWeight: '700', color: '#5B21FF' },
  suspendedTag: { fontSize: 12, color: '#E53935', fontWeight: '600' },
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
    marginBottom: 12,
  },
  searchInput: {
    fontSize: 14,
    color: '#322F38',
    paddingVertical: 2,
  },
  searchBar: {
    backgroundColor: '#fff',
    borderWidth: 1,
    borderColor: '#DCD9E2',
    borderRadius: 12,
    paddingHorizontal: 14,
    paddingVertical: 11,
  },
  list: {
    paddingHorizontal: 20,
    paddingBottom: 20,
  },
  card: {
    backgroundColor: '#fff',
    borderWidth: 1,
    borderColor: '#DCD9E2',
    borderRadius: 14,
    padding: 12,
    marginBottom: 10,
  },
  connTop: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 12,
    marginBottom: 10,
  },
  creditPill: {
    backgroundColor: '#F1ECFF',
    borderRadius: 20,
    paddingHorizontal: 10,
    paddingVertical: 5,
  },
  creditPillText: {
    fontSize: 11,
    fontWeight: '600',
    color: '#5B21FF',
  },
  chatShortcutBtn: {
    backgroundColor: '#F1ECFF',
    borderRadius: 8,
    paddingHorizontal: 12,
    paddingVertical: 8,
  },
  chatShortcutBtnWide: {
    backgroundColor: '#F1ECFF',
    borderRadius: 10,
    paddingVertical: 12,
    alignItems: 'center',
    marginBottom: 20,
  },
  chatShortcutBtnWideText: {
    color: '#5B21FF',
    fontSize: 14,
    fontWeight: '700',
  },
  chatShortcutBtnText: {
    color: '#5B21FF',
    fontSize: 12,
    fontWeight: '600',
  },
  avatar: {
    width: 44,
    height: 44,
    borderRadius: 12,
    backgroundColor: '#F1ECFF',
    justifyContent: 'center',
    alignItems: 'center',
    fontSize: 20,
  },
  avatarText: {
    fontSize: 20,
  },
  connInfo: {
    flex: 1,
  },
  nameRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 6,
    marginBottom: 3,
  },
  name: {
    fontSize: 13,
    fontWeight: '700',
    color: '#322F38',
  },
  badge: {
    fontSize: 9,
    fontWeight: '800',
    color: '#fff',
    backgroundColor: '#5B21FF',
    paddingHorizontal: 6,
    paddingVertical: 2,
    borderRadius: 6,
  },
  desc: {
    fontSize: 11,
    color: '#736F7A',
  },
  pfTop: { flexDirection: 'row', alignItems: 'center', gap: 8 },
  pfToggle: { borderWidth: 1, borderColor: '#DCD9E2', borderRadius: 12, paddingHorizontal: 14, paddingVertical: 11, backgroundColor: '#fff' },
  pfToggleOn: { borderColor: '#5B21FF', backgroundColor: '#F1ECFF' },
  pfToggleText: { fontSize: 14, color: '#65626B' },
  pfToggleTextOn: { color: '#5B21FF', fontWeight: '600' },
  pfBox: { marginTop: 10, gap: 8 },
  pfLabel: { fontSize: 12, color: '#8F8C95', marginTop: 4 },
  pfRow: { flexDirection: 'row', flexWrap: 'wrap', gap: 6 },
  pfChip: { borderWidth: 1, borderColor: '#E4E1EA', borderRadius: 16, paddingHorizontal: 12, paddingVertical: 7, backgroundColor: '#fff' },
  pfChipOn: { borderColor: '#5B21FF', backgroundColor: '#F1ECFF' },
  pfChipText: { fontSize: 13, color: '#54515A' },
  pfChipTextOn: { color: '#5B21FF', fontWeight: '600' },
  pfReset: { alignSelf: 'flex-start', paddingVertical: 6 },
  pfResetText: { fontSize: 13, color: '#65626B', textDecorationLine: 'underline' },
  statsLine: { fontSize: 12, color: '#54515A', marginBottom: 6, lineHeight: 18 },
  statsHint: { fontSize: 12, color: '#736F7A', marginTop: 8, lineHeight: 18 },
  meta: {
    flexDirection: 'row',
    justifyContent: 'space-between',
    fontSize: 11,
  },
  price: {
    fontSize: 12,
    fontWeight: '800',
    color: '#322F38',
  },
  rating: {
    color: '#736F7A',
  },
  partnerSub: {
    fontSize: 13,
    color: '#6E6A75',
    marginTop: 4,
  },
  careerText: {
    fontSize: 13,
    fontWeight: '600',
    color: '#322F38',
    marginBottom: 6,
  },
  distBlock: {
    paddingVertical: 10,
    borderBottomWidth: 1,
    borderBottomColor: '#F1EFF4',
  },
  distLabel: {
    fontSize: 13,
    fontWeight: '600',
    color: '#65626B',
    marginBottom: 6,
  },
  distHint: {
    fontSize: 12,
    color: '#736F7A',
    marginTop: 8,
    lineHeight: 18,
  },
  reviewScore: {
    color: '#322F38',
    fontWeight: '600',
  },
  bottomSheet: {
    backgroundColor: '#fff',
    borderTopLeftRadius: 20,
    borderTopRightRadius: 20,
    maxHeight: '90%',
    paddingBottom: 20,
  },
  modalContent: {
    paddingHorizontal: 20,
    paddingTop: 20,
  },
  modalClose: {
    alignSelf: 'flex-end',
    padding: 10,
    marginBottom: 10,
  },
  modalCloseText: {
    fontSize: 24,
    color: '#736F7A',
  },
  modalHeader: {
    alignItems: 'center',
    marginBottom: 30,
  },
  modalTitle: {
    fontSize: 20,
    fontWeight: '700',
    color: '#322F38',
    marginTop: 12,
  },
  modalSection: {
    marginBottom: 30,
  },
  modalSectionTitle: {
    fontSize: 14,
    fontWeight: '700',
    color: '#322F38',
    marginBottom: 12,
  },
  infoRow: {
    flexDirection: 'row',
    justifyContent: 'space-between',
    alignItems: 'center',
    paddingVertical: 10,
    borderBottomWidth: 1,
    borderBottomColor: '#EFEDF2',
  },
  infoLabel: {
    fontSize: 13,
    color: '#65626B',
  },
  infoValue: {
    fontSize: 13,
    fontWeight: '600',
    color: '#322F38',
  },
  contactBtn: {
    backgroundColor: '#5B21FF',
    borderRadius: 10,
    paddingVertical: 14,
    alignItems: 'center',
    marginTop: 20,
    marginBottom: 40,
  },
  contactBtnText: {
    color: '#fff',
    fontSize: 14,
    fontWeight: '700',
  },
  approvedStatus: {
    backgroundColor: '#F1ECFF',
    borderRadius: 10,
    paddingVertical: 14,
    alignItems: 'center',
    marginTop: 20,
    marginBottom: 40,
    borderWidth: 1,
    borderColor: '#5B21FF',
  },
  approvedStatusText: {
    color: '#5B21FF',
    fontSize: 14,
    fontWeight: '700',
  },
  buttonDisabled: {
    opacity: 0.6,
  },
  approveBtn: {
    backgroundColor: '#5B21FF',
    paddingHorizontal: 12,
    paddingVertical: 6,
    borderRadius: 6,
  },
  approveBtnText: {
    fontSize: 12,
    fontWeight: '600',
    color: '#fff',
  },
  rejectBtn: {
    borderWidth: 1,
    borderColor: '#DCD9E2',
    paddingHorizontal: 12,
    paddingVertical: 6,
    borderRadius: 6,
  },
  rejectBtnText: {
    fontSize: 12,
    fontWeight: '600',
    color: '#65626B',
  },
  bioText: {
    fontSize: 13,
    color: '#65626B',
    lineHeight: 20,
  },
  modalButtonGroup: {
    flexDirection: 'row',
    gap: 10,
    marginTop: 20,
    marginBottom: 40,
  },
  buttonGroup: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    gap: 8,
    marginTop: 12,
  },
  optionBtn: {
    borderWidth: 1,
    borderColor: '#DCD9E2',
    borderRadius: 10,
    paddingHorizontal: 16,
    paddingVertical: 10,
  },
  optionBtnSelected: {
    backgroundColor: '#5B21FF',
    borderColor: '#5B21FF',
  },
  optionBtnText: {
    fontSize: 13,
    fontWeight: '600',
    color: '#65626B',
  },
  optionBtnTextSelected: {
    color: '#fff',
  },
  packagePrice: {
    fontSize: 18,
    fontWeight: '800',
    color: '#5B21FF',
    textAlign: 'right',
    marginTop: 12,
  },
  tabContainer: {
    flexDirection: 'row',
    paddingHorizontal: 20,
    marginBottom: 16,
    gap: 8,
  },
  tab: {
    flex: 1,
    paddingVertical: 10,
    paddingHorizontal: 12,
    borderBottomWidth: 2,
    borderBottomColor: '#EFEDF2',
    alignItems: 'center',
  },
  activeTab: {
    borderBottomColor: '#5B21FF',
  },
  tabText: {
    fontSize: 12,
    fontWeight: '600',
    color: '#736F7A',
  },
  activeTabText: {
    color: '#5B21FF',
  },
  emptyTab: {
    paddingHorizontal: 20,
    paddingVertical: 40,
    alignItems: 'center',
  },
  placeholderText: {
    fontSize: 14,
    color: '#736F7A',
  },
  badgeText: {
    fontSize: 9,
    fontWeight: '800',
    color: '#fff',
  },
  approvedStatusBadge: {
    fontSize: 14,
    fontWeight: '600',
    color: '#5B21FF',
  },
  emptyInvite: { alignItems: 'center', gap: 8, paddingHorizontal: 20 },
  emptyInviteT: { fontSize: 17, fontWeight: '700', color: '#322F38' },
  emptyInviteS: { fontSize: 14, color: '#6E6A75', textAlign: 'center', lineHeight: 21 },
  emptyInviteBtn: { marginTop: 12, backgroundColor: '#5B21FF', borderRadius: 12, height: 50, paddingHorizontal: 28, alignItems: 'center', justifyContent: 'center' },
  emptyInviteBtnT: { color: '#fff', fontSize: 16, fontWeight: '700' },
  bulkRow: { marginHorizontal: 20, marginTop: 12 },
  sortRow: { flexDirection: 'row', gap: 14, marginTop: 10, paddingHorizontal: 2 },
  sortT: { fontSize: 13, color: '#6E6A75' },
  sortTOn: { color: '#322F38', fontWeight: '700' },
  filterWrap: {
    paddingHorizontal: 20,
    marginBottom: 8,
  },
  listHead: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', gap: 8, marginBottom: 8 },
  listHeadTitle: { flexShrink: 1, fontSize: 13, fontWeight: '700', color: '#322F38' },
  subTabContainer: {
    flexDirection: 'row',
    paddingHorizontal: 20,
    marginBottom: 16,
    gap: 8,
  },
  subTab: {
    flex: 1,
    paddingVertical: 8,
    paddingHorizontal: 12,
    borderBottomWidth: 1,
    borderBottomColor: '#EFEDF2',
    alignItems: 'center',
  },
  // 보라 밑줄은 subTabLine이 따로 그리며 미끄러진다 (칸에는 회색 바닥선만)
  activeSubTab: {},
  subTabLine: { bottom: 0, height: 2, borderRadius: 1, backgroundColor: '#5B21FF' },
  subTabText: {
    fontSize: 11,
    fontWeight: '600',
    color: '#736F7A',
  },
  activeSubTabText: {
    color: '#5B21FF',
  },
  approvedCard: {
    backgroundColor: '#F1ECFF',
    borderLeftColor: '#5B21FF',
    borderLeftWidth: 3,
  },
  approvedBadge: {
    backgroundColor: '#5B21FF',
    paddingHorizontal: 8,
    paddingVertical: 4,
    borderRadius: 4,
    marginLeft: 8,
  },
  approvedBadgeText: {
    color: '#fff',
    fontSize: 10,
    fontWeight: '600',
  },
  matchTimelineCard: {
    backgroundColor: '#F1ECFF',
    borderRadius: 12,
    padding: 14,
    marginBottom: 10,
    marginHorizontal: 20,
    borderLeftWidth: 4,
    borderLeftColor: '#5B21FF',
  },
  matchHeader: {
    flexDirection: 'row',
    justifyContent: 'space-between',
    alignItems: 'center',
    marginBottom: 12,
  },
  matchTitle: {
    fontSize: 13,
    fontWeight: '700',
    color: '#322F38',
  },
  matchDate: {
    fontSize: 11,
    color: '#736F7A',
  },
  timeline: {
    flexDirection: 'row',
    alignItems: 'center',
    paddingHorizontal: 4,
  },
  timelineStep: {
    alignItems: 'center',
    flex: 1,
  },
  timelineCircle: {
    width: 28,
    height: 28,
    borderRadius: 14,
    justifyContent: 'center',
    alignItems: 'center',
    marginBottom: 6,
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
  timelineIcon: {
    fontSize: 14,
    fontWeight: '700',
    color: '#5B21FF',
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
});
