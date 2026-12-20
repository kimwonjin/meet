import React, { useState, useEffect, useCallback } from 'react';
import SkeletonScreen from '@/components/Skeleton';
import { IconText, SearchInput, Icon, Chevron } from '@/components/Icon';
import { feeText, isFreeFee } from '@/lib/fee';
import { usePullRefresh } from '@/hooks/use-pull-refresh';
import {
  View,
  Text,
  ScrollView,
  StyleSheet,
  TouchableOpacity,
  ActivityIndicator,
  FlatList,
  TextInput,
} from 'react-native';
import { useFocusEffect, useRouter } from 'expo-router';
import AsyncStorage from '@react-native-async-storage/async-storage';
import BottomSheet from '@/components/BottomSheet';
import { supabase } from '@/lib/supabase';
import { useAuth } from '@/contexts/AuthContext';
import { useToast } from '@/contexts/ToastContext';
import { formatRegions, partnerIntro } from '@/lib/format';
import { allyFit, ALLY_FIT_MIN_MEMBERS } from '@/lib/allyFit';
import { AllyRules, DEFAULT_ALLY_RULES, MIN_MEMBER_OPTIONS, fetchAllyRules, fetchRulesOf, regionsOf, ruleBlock, rulesSummary, saveAllyRules } from '@/lib/allyRules';
import { useConfirm } from '@/contexts/ConfirmContext';
import { createNotification } from '@/lib/notifications';
import { getOrCreateThread, sendMessage } from '@/lib/chat';
import { acceptAlliance, countAllyMembers, fetchRequestNote, ALLIANCE_NOTE_PREFIX } from '@/lib/alliance';
import PartnerComposition from '@/components/PartnerComposition';
import { Avatar } from '@/components/ProfilePhoto';
import { fetchDistricts } from '@/lib/regions';

// 동맹: 매칭 탭의 '동맹' 칸에 들어가는 화면 (마이·홈·알림에서도 이 칸으로 연결된다)
// onIncoming: 받은 동맹 요청 수 (매칭 탭의 '동맹' 칸 숫자)
export default function AlliancesPanel({ onIncoming }: { onIncoming?: (n: number) => void }) {
  const { user } = useAuth();
  const router = useRouter();
  const toast = useToast();
  const confirm = useConfirm();
  const [loading, setLoading] = useState(true);
  const [otherConnectors, setOtherConnectors] = useState<any[]>([]);
  const [alliances, setAlliances] = useState<any[]>([]);
  const [selectedAlly, setSelectedAlly] = useState<any | null>(null);
  const [poolStats, setPoolStats] = useState<any | null>(null);
  const [loadingStats, setLoadingStats] = useState(false);
  const [allianceProcessingId, setAllianceProcessingId] = useState<string | null>(null);
  // 다른 파트너 찾기: 이름·회사명·지역
  const [query, setQuery] = useState('');
  // 회원 구성으로 찾기: 파트너별 회원 수·성별·연령대·지역 (null = SQL 실행 전이라 지역만)
  const [directory, setDirectory] = useState<Record<string, any> | null>(null);
  // 내 활동 지역 (회원 수가 적어 회원 지역이 공개되지 않을 때 궁합 계산에 쓴다)
  const [myRegion, setMyRegion] = useState<string | null>(null);
  const [filterOpen, setFilterOpen] = useState(false);
  const [fGender, setFGender] = useState<'all' | 'M' | 'F'>('all');
  const [fAges, setFAges] = useState<number[]>([]); // 20, 30, 40(=40대 이상)
  const [fRegions, setFRegions] = useState<string[]>([]);
  const [fFit, setFFit] = useState<0 | 60 | 80>(0); // 궁합 점수 이상
  const [fitInfoOpen, setFitInfoOpen] = useState(false);
  // 동맹 전 회원 미리보기: 사진은 흐리게, 이름은 가리고, 성별·나이·지역만 (null = 불러오는 중)
  const [previewMembers, setPreviewMembers] = useState<any[] | null>(null);
  // 동맹 받는 조건 (칸이 없으면 rulesAvail=false → 이 기능을 숨긴다)
  const [rulesAvail, setRulesAvail] = useState(false);
  const [rulesMap, setRulesMap] = useState<Record<string, AllyRules>>({});
  const [rulesOpen, setRulesOpen] = useState(false);
  const [rulesDraft, setRulesDraft] = useState<AllyRules>(DEFAULT_ALLY_RULES);
  const [savingRules, setSavingRules] = useState(false);
  const [fCanReq, setFCanReq] = useState(false); // 지금 요청할 수 있는 파트너만
  // 받은 동맹 요청의 한마디 (프로필 시트에서 보여 준다). undefined = 불러오는 중
  const [allyNote, setAllyNote] = useState<string | null | undefined>(null);
  // 방금 맺은 동맹: 다음 할 일(동맹 회원 보기)을 바로 안내한다. count undefined = 세는 중
  const [justAllied, setJustAllied] = useState<{ name: string; count?: number | null } | null>(null);

  useEffect(() => {
    fetchAlliances();
  }, []);

  useFocusEffect(
    useCallback(() => {
      fetchAlliances();
    }, [])
  );
  const pullRefresh = usePullRefresh(() => fetchAlliances());

  async function fetchAlliances() {
    if (!user) return;
    try {
      const { data: allConnectors } = await supabase.from('connectors').select('*').eq('status', 'approved');
      const otherConnectorIds = (allConnectors || []).map((c: any) => c.id).filter((id: string) => id !== user.id);
      const { data: otherConnUsers } = await supabase
        .from('users')
        .select('id, name, withdrawn_at, suspended_at')
        .in('id', otherConnectorIds.length ? otherConnectorIds : ['00000000-0000-0000-0000-000000000000']);
      const others = (allConnectors || [])
        // 탈퇴·정지된 파트너는 동맹 후보에서 뺀다
        .filter((c: any) => { const u = (otherConnUsers || []).find((x: any) => x.id === c.id); return c.id !== user.id && !u?.withdrawn_at && !u?.suspended_at; })
        .map((c: any) => ({ ...c, name: (otherConnUsers || []).find((u: any) => u.id === c.id)?.name }));
      setOtherConnectors(others);
      setMyRegion((allConnectors || []).find((c: any) => c.id === user.id)?.main_region ?? null);
      fetchAllyRules().then(({ available, map }) => { setRulesAvail(available); setRulesMap(map); }).catch(() => setRulesAvail(false));
      supabase.rpc('fn_partner_directory').then(({ data, error }) => {
        setDirectory(error || !Array.isArray(data) ? null : Object.fromEntries(data.map((d: any) => [d.id, d])));
      });

      const { data: allianceRows } = await supabase
        .from('connector_alliances')
        .select('*')
        .or(`connector_1_id.eq.${user.id},connector_2_id.eq.${user.id}`)
        .in('status', ['PENDING', 'ACTIVE']);
      setAlliances(allianceRows || []);
      onIncoming?.((allianceRows || []).filter((a: any) => a.status === 'PENDING' && a.requested_by !== user.id).length);
    } catch (error) {
      console.error('Alliances fetch error:', error);
    } finally {
      setLoading(false);
    }
  }

  function getAllianceWith(otherId: string) {
    return alliances.find((a) => a.connector_1_id === otherId || a.connector_2_id === otherId);
  }

  // 받은 요청 → 동맹 중 → 보낸 요청 → 나머지 순, 검색어로 거른다
  const rank = (c: any) => {
    const a = getAllianceWith(c.id);
    if (a?.status === 'PENDING' && a.requested_by !== user?.id) return 0;
    if (a?.status === 'ACTIVE') return 1;
    if (a?.status === 'PENDING') return 2;
    return 3;
  };
  const q = query.trim().toLowerCase();
  const toggleIn = <T,>(list: T[], v: T) => (list.includes(v) ? list.filter((x) => x !== v) : [...list, v]);
  const filterCount = (fGender !== 'all' ? 1 : 0) + fAges.length + fRegions.length + (fFit ? 1 : 0) + (fCanReq ? 1 : 0);
  // 내가 이 파트너에게 동맹을 요청할 수 있는지 (상대가 정한 조건 기준). 이미 요청·동맹 중이면 보지 않는다
  const myRegions = regionsOf(myRegion);
  const myTotal = directory && user ? (directory[user.id]?.total ?? 0) : null;
  const blockOf = (c: any) => (rulesAvail ? ruleBlock(rulesMap[c.id], { total: myTotal, regions: myRegions }, { regions: regionsOf(c.main_region) }) : null);
  const myRules = (user && rulesMap[user.id]) || DEFAULT_ALLY_RULES;
  // 조건 시트 미리보기: 이 조건이면 다른 파트너 중 몇 곳이 나에게 요청할 수 있는지
  const draftPassCount = otherConnectors.filter((c) => !ruleBlock(rulesDraft, { total: directory ? (directory[c.id]?.total ?? 0) : null, regions: regionsOf(c.main_region) }, { regions: myRegions })).length;
  // 찾는 조건(성별·연령대)에 맞는 회원 수. 연령대는 회원이 적은 파트너는 공개하지 않아 null
  const matchCount = (c: any): number | null => {
    const d = directory?.[c.id];
    if (!d) return null;
    if (!fAges.length) return fGender === 'M' ? d.male : fGender === 'F' ? d.female : d.total;
    if (!d.ages) return null;
    return (d.ages as any[])
      .filter((a) => (fGender === 'all' || a.gender === fGender) && fAges.includes(Math.min(40, a.decade)))
      .reduce((n, a) => n + a.count, 0);
  };
  // 지역: 파트너 활동 지역 또는 회원 지역
  const inRegions = (c: any) => {
    if (!fRegions.length) return true;
    const own = formatRegions(c.main_region) || '';
    const memberRegions = ((directory?.[c.id]?.regions as any[]) || []).map((r) => r.label as string);
    return fRegions.some((r) => own.includes(r) || memberRegions.some((m) => m.includes(r)));
  };
  const composing = fGender !== 'all' || fAges.length > 0;
  // 동맹 궁합 (지역·나이대·남녀 균형). 회원 정보가 없으면 null
  // 내 회원이 적으면 궁합 대신 한 줄 안내 (카드마다 반복하지 않는다)
  const fewForFit = !!directory && !!user && (directory[user.id]?.total ?? 0) < ALLY_FIT_MIN_MEMBERS;
  const fitOf = (c: any) => (directory && user ? allyFit(directory[user.id], directory[c.id], myRegion, c.main_region) : null);
  const shownConnectors = otherConnectors
    .filter((c) => !q || [c.name, c.business_name, formatRegions(c.main_region), partnerIntro(c)].some((v) => (v || '').toLowerCase().includes(q)))
    .filter(inRegions)
    .filter((c) => !fFit || Math.round((fitOf(c)?.score ?? 0) * 100) >= fFit)
    .filter((c) => !fCanReq || (!getAllianceWith(c.id) && !blockOf(c)))
    .filter((c) => !composing || (matchCount(c) ?? 0) > 0)
    // 조건을 고르면 맞는 회원이 많은 순, 아니면 받은 요청 → 동맹 중 → 보낸 요청 → 나머지 (같은 묶음 안에서는 궁합이 좋은 순)
    .sort((a, b) => (composing ? (matchCount(b) ?? 0) - (matchCount(a) ?? 0) : 0) || rank(a) - rank(b) || (fitOf(b)?.score ?? -1) - (fitOf(a)?.score ?? -1));
  const hiddenSmall = composing && fAges.length ? otherConnectors.filter((c) => directory?.[c.id] && !directory[c.id].ages).length : 0;
  const REGIONS = ['서울', '경기', '인천', '강원', '충청', '전라', '경상', '제주'];
  const chip = (label: string, on: boolean, onPress: () => void) => (
    <TouchableOpacity key={label} style={[styles.fChip, on && styles.fChipOn]} onPress={onPress} accessibilityLabel={`필터 ${label}`} accessibilityState={{ selected: on }}>
      <Text style={[styles.fChipText, on && styles.fChipTextOn]}>{label}</Text>
    </TouchableOpacity>
  );

  // 답 없는 보낸 요청: 7일이 지나면 '다시 알리기'를 한 번 할 수 있다 (이 기기에서 알린 요청은 기억)
  const STALE_DAYS = 7;
  const [reminded, setReminded] = useState<Record<string, true>>({});
  const [remindingId, setRemindingId] = useState<string | null>(null);
  useEffect(() => {
    AsyncStorage.getItem('ally_reminded').then((v) => { try { setReminded(v ? JSON.parse(v) : {}); } catch {} }).catch(() => {});
  }, []);
  const isStale = (a: any) => !!a?.created_at && Date.now() - new Date(a.created_at).getTime() >= STALE_DAYS * 86400000;
  async function remindAlliance(a: any, otherId: string) {
    if (!user || remindingId) return;
    setRemindingId(a.id);
    try {
      await createNotification({
        userId: otherId,
        type: 'alliance_requested',
        title: '동맹 요청이 아직 기다리고 있어요',
        body: `${user.name}님의 동맹 요청에 답해 주세요`,
        route: '/alliances',
      });
      const next = { ...reminded, [a.id]: true as const };
      setReminded(next);
      AsyncStorage.setItem('ally_reminded', JSON.stringify(next)).catch(() => {});
      toast.show('✓ 다시 알렸어요', 'success');
    } catch {
      toast.show('알림을 보내지 못했어요. 잠시 후 다시 시도해 주세요', 'error');
    } finally {
      setRemindingId(null);
    }
  }

  // 동맹 요청 시트: 한마디를 적어 보내면 상대 파트너와의 채팅방에도 남는다
  const [requestTarget, setRequestTarget] = useState<{ id: string; name: string } | null>(null);
  const [requestNote, setRequestNote] = useState('');
  const DEFAULT_NOTE = '안녕하세요! 서로 회원을 소개하면 좋을 것 같아 동맹 신청드려요 😊';

  function showBlock(b: { kind: string; text: string }) {
    if (b.kind === 'members') toast.show(b.text, 'info', { label: '회원 모으기', onPress: () => router.push('/connectors') });
    else toast.show(b.text, 'info');
  }

  async function saveRules() {
    if (!user || savingRules) return;
    setSavingRules(true);
    try {
      const { error } = await saveAllyRules(user.id, rulesDraft);
      if (error) throw error;
      setRulesMap((m) => ({ ...m, [user.id]: rulesDraft }));
      setRulesOpen(false);
      toast.show('✓ 동맹 받는 조건을 저장했어요', 'success');
    } catch {
      toast.show('저장하지 못했어요. 잠시 후 다시 시도해 주세요', 'error');
    } finally {
      setSavingRules(false);
    }
  }

  async function handleRequestAlliance(otherId: string, note = '') {
    if (!user) return;
    setAllianceProcessingId(otherId);
    try {
      // 화면을 연 사이 상대가 조건을 바꿨을 수 있으니 보내기 직전에 한 번 더 확인한다
      if (rulesAvail) {
        const fresh = await fetchRulesOf(otherId);
        const other = otherConnectors.find((c) => c.id === otherId);
        const blk = fresh ? ruleBlock(fresh, { total: myTotal, regions: myRegions }, { regions: regionsOf(other?.main_region) }) : null;
        if (blk) {
          if (fresh) setRulesMap((m) => ({ ...m, [otherId]: fresh }));
          showBlock(blk);
          return;
        }
      }
      const { error } = await supabase.from('connector_alliances').insert([
        { connector_1_id: user.id, connector_2_id: otherId, status: 'PENDING', requested_by: user.id },
      ]);
      if (error) {
        // 그 사이 상대가 먼저 요청했거나 이미 동맹인 경우: 목록을 새로 불러와 받은 요청에서 바로 수락할 수 있게 한다
        if ((error as any).code === '23505') {
          toast.show('상대가 먼저 동맹을 요청했어요. 목록에서 바로 수락할 수 있어요', 'info');
          await fetchAlliances();
          return;
        }
        throw error;
      }

      const msg = note.trim();
      await createNotification({
        userId: otherId,
        type: 'alliance_requested',
        title: '새로운 동맹 요청이 도착했습니다',
        body: msg ? `${user.name}님: ${msg.slice(0, 60)}` : `${user.name}님이 동맹을 요청했습니다`,
        route: '/alliances',
      });
      // 한마디는 채팅으로도 보내서 받은 사람이 바로 답할 수 있게 한다
      if (msg) {
        const threadId = await getOrCreateThread(user.id, otherId).catch(() => null);
        if (threadId) await sendMessage(threadId, user.id, `${ALLIANCE_NOTE_PREFIX}${msg}`).catch(() => {});
      }

      toast.show('✓ 동맹을 요청했어요. 한마디는 채팅에서도 볼 수 있어요', 'success');
      await fetchAlliances();
    } catch (error) {
      toast.show('동맹 요청 중 오류가 발생했습니다', 'error');
    } finally {
      setAllianceProcessingId(null);
    }
  }

  async function handleAcceptAlliance(allianceId: string) {
    setAllianceProcessingId(allianceId);
    try {
      const alliance = alliances.find((a) => a.id === allianceId);
      // 상대가 그 사이 요청을 취소했으면 수락되지 않는다
      const r = await acceptAlliance(alliance ?? { id: allianceId }, user?.name);
      if (r === 'gone') {
        toast.show('상대가 요청을 취소했거나 이미 처리된 요청이에요', 'info');
      } else {
        setSelectedAlly(null);
        const otherId = alliance ? (alliance.connector_1_id === user?.id ? alliance.connector_2_id : alliance.connector_1_id) : null;
        const other = otherConnectors.find((c) => c.id === otherId);
        setJustAllied({ name: other?.business_name || other?.name || '파트너' });
        if (otherId) countAllyMembers(otherId).then((n) => setJustAllied((j) => (j ? { ...j, count: n } : j))).catch(() => {});
      }
      await fetchAlliances();
    } catch (error) {
      toast.show('처리 중 오류가 발생했습니다', 'error');
    } finally {
      setAllianceProcessingId(null);
    }
  }

  async function handleTerminateAlliance(allianceId: string) {
    setAllianceProcessingId(allianceId);
    try {
      const alliance = alliances.find((a) => a.id === allianceId);

      // 해지와 함께 상대 동의를 기다리던 동맹 매칭도 닫는다 (진행 중인 매칭은 끝까지 진행)
      const { data: result, error } = await supabase.rpc('fn_terminate_alliance', { p_alliance_id: allianceId, p_connector_id: user?.id });
      if (error || !result) throw error;
      if (!result.ok) {
        toast.show('이미 해지된 동맹이에요', 'info');
        await fetchAlliances();
        return;
      }
      const wasPending = result.was_pending;
      const otherId = alliance ? (alliance.connector_1_id === user?.id ? alliance.connector_2_id : alliance.connector_1_id) : null;
      if (!wasPending && otherId) {
        await createNotification({
          userId: otherId,
          type: 'alliance_terminated',
          title: '동맹이 해지되었습니다',
          body: `${user?.name}님과의 동맹이 해지되었어요. ${Number(result.closed_matches) > 0 ? `동의를 기다리던 제안 ${result.closed_matches}건은 취소됐고, ` : ''}회원에게 넘어간 동맹 매칭은 끝까지 진행돼요`,
          route: '/alliances',
        });
      }

      if (wasPending && alliance?.requested_by && alliance.requested_by !== user?.id) {
        await createNotification({
          userId: alliance.requested_by,
          type: 'alliance_rejected',
          title: '동맹 요청이 거절되었습니다',
          body: `${user?.name}님이 동맹 요청을 거절했습니다`,
          route: '/alliances',
        });
      }

      toast.show(Number(result.closed_matches) > 0 ? `동맹을 해지했어요. 동의 대기 제안 ${result.closed_matches}건이 취소됐어요` : '동맹을 해지했습니다', 'info');
      await fetchAlliances();
    } catch (error) {
      toast.show('처리 중 오류가 발생했습니다', 'error');
    } finally {
      setAllianceProcessingId(null);
    }
  }

  async function loadPreviewMembers(connectorId: string) {
    try {
      const { data: reqs } = await supabase.from('hopeful_requests').select('hopeful_id').eq('connector_id', connectorId).eq('status', 'approved');
      const ids = [...new Set((reqs || []).map((r: any) => r.hopeful_id))];
      if (!ids.length) { setPreviewMembers([]); return; }
      // 이름·회사·자기소개처럼 사람을 알아볼 수 있는 것은 가져오지 않는다
      const [{ data: us }, districts] = await Promise.all([
        supabase.from('users').select('id, gender, age, location, photo_urls, height, body_type, job, education, religion, smoking, drinking, withdrawn_at, suspended_at').in('id', ids),
        fetchDistricts(ids).catch(() => new Map<string, string>()),
      ]);
      setPreviewMembers(((us || []) as any[]).filter((u) => !u.withdrawn_at && !u.suspended_at).map((u) => ({ ...u, district: districts.get(u.id) || null })));
    } catch {
      setPreviewMembers([]);
    }
  }

  async function handleViewAlly(conn: any) {
    if (!user) return;
    setSelectedAlly(conn);
    const a = getAllianceWith(conn.id);
    if (a?.status === 'PENDING' && a.requested_by !== user.id) {
      setAllyNote(undefined);
      fetchRequestNote(user.id, conn.id).then(setAllyNote).catch(() => setAllyNote(null));
    } else {
      setAllyNote(null);
    }
    setPreviewMembers(null);
    if (a?.status !== 'ACTIVE') loadPreviewMembers(conn.id);
    setLoadingStats(true);
    setPoolStats(null);
    try {
      // 회원이 파트너 정보에서 보는 것과 같은 실시간 회원 구성
      const { data, error } = await supabase.rpc('fn_partner_overview', { p_connector_id: conn.id, p_include_allies: false });
      if (error) throw error;
      setPoolStats(data);
    } catch (error) {
      setPoolStats({ error: true });
    } finally {
      setLoadingStats(false);
    }
  }

  if (loading) {
    return <SkeletonScreen />;
  }

  return (
    <View style={styles.container}>
      {/* 회원·매칭 탭과 같은 배치: 제목 줄 오른쪽에 필터, 아래 검색 */}
      {otherConnectors.length > 0 && (
        <View style={styles.searchWrap}>
          <View style={styles.listHead}>
            <View style={{ flex: 1 }}>
              <Text style={styles.listHeadTitle} numberOfLines={1}>다른 파트너 {shownConnectors.length}곳</Text>
              {fewForFit && <Text style={styles.fitFew}>내 회원이 {ALLY_FIT_MIN_MEMBERS}명 이상 모이면 동맹 궁합을 알려 드려요</Text>}
              {rulesAvail && (
                <TouchableOpacity onPress={() => { setRulesDraft(myRules); setRulesOpen(true); }} accessibilityLabel="내 동맹 받는 조건" hitSlop={6}>
                  <IconText name="shield-checkmark-outline" style={styles.myRulesLine} numberOfLines={1}>내 동맹 받는 조건: {rulesSummary(myRules, myRegions) || '상관없음'} <Chevron dir="right" size={15} /></IconText>
                </TouchableOpacity>
              )}
            </View>
            <TouchableOpacity
              style={[styles.fToggle, (filterOpen || filterCount > 0) && styles.fToggleOn]}
              onPress={() => setFilterOpen(!filterOpen)}
              accessibilityLabel={filterOpen ? '필터 접기' : '필터 펼치기'}
            >
              <Text style={[styles.fToggleText, (filterOpen || filterCount > 0) && styles.fToggleTextOn]}>
                필터{filterCount > 0 ? ` ${filterCount}` : ''} <Chevron dir={filterOpen ? 'up' : 'down'} size={16} />
              </Text>
            </TouchableOpacity>
          </View>
          <SearchInput
            boxStyle={{ flex: 0 }}
            style={styles.search}
            placeholder="이름·회사명·지역으로 찾기"
            placeholderTextColor="#A9A6AF"
            value={query}
            onChangeText={setQuery}
            accessibilityLabel="파트너 찾기"
          />
        </View>
      )}
      {filterOpen && (
        <View style={styles.fBox}>
          {directory && (
            <>
              <Text style={styles.fLabel}>찾는 회원</Text>
              <View style={styles.fRow}>
                {chip('전체', fGender === 'all', () => setFGender('all'))}
                {chip('남성', fGender === 'M', () => setFGender('M'))}
                {chip('여성', fGender === 'F', () => setFGender('F'))}
                <View style={styles.fDivider} />
                {[20, 30, 40].map((d) => chip(d === 40 ? '40대+' : `${d}대`, fAges.includes(d), () => setFAges(toggleIn(fAges, d))))}
              </View>
            </>
          )}
          <Text style={styles.fLabel}>지역 (활동 지역·회원 지역)</Text>
          <View style={styles.fRow}>{REGIONS.map((r) => chip(r, fRegions.includes(r), () => setFRegions(toggleIn(fRegions, r))))}</View>
          {directory && !fewForFit && (
            <>
              <View style={styles.fLabelRow}>
                <Text style={[styles.fLabel, { marginTop: 0, marginBottom: 0 }]}>궁합 점수</Text>
                <TouchableOpacity onPress={() => setFitInfoOpen(true)} hitSlop={10} accessibilityLabel="궁합 점수 설명">
                  <Text style={styles.fitInfo}>ⓘ</Text>
                </TouchableOpacity>
              </View>
              <View style={styles.fRow}>
                {chip('전체', fFit === 0, () => setFFit(0))}
                {chip('60점 이상', fFit === 60, () => setFFit(60))}
                {chip('80점 이상', fFit === 80, () => setFFit(80))}
              </View>
            </>
          )}
          {rulesAvail && (
            <View style={[styles.fRow, { marginTop: 8 }]}>{chip('지금 요청할 수 있는 파트너만', fCanReq, () => setFCanReq(!fCanReq))}</View>
          )}
          {filterCount > 0 && (
            <TouchableOpacity onPress={() => { setFGender('all'); setFAges([]); setFRegions([]); setFFit(0); setFCanReq(false); }} style={{ alignSelf: 'flex-start', paddingVertical: 4 }}>
              <Text style={styles.fReset}>필터 초기화</Text>
            </TouchableOpacity>
          )}
        </View>
      )}

      {otherConnectors.length === 0 ? (
        <View style={styles.emptyTab}>
          <Text style={styles.placeholderText}>동맹을 맺을 수 있는 다른 파트너가 없습니다</Text>
        </View>
      ) : (
        <FlatList
          data={shownConnectors}
          ListEmptyComponent={<Text style={[styles.placeholderText, { textAlign: 'center', marginTop: 40 }]}>{q ? `'${query}'에 ` : '조건에 '}맞는 파트너가 없어요</Text>}
          ListFooterComponent={hiddenSmall > 0 ? <Text style={styles.fFoot}>회원이 적어 연령대를 공개하지 않은 파트너 {hiddenSmall}곳은 빠졌어요</Text> : null}
          keyExtractor={(item) => item.id}
          refreshControl={pullRefresh}
          style={{ flex: 1 }}
          contentContainerStyle={styles.list}
          renderItem={({ item }) => {
            const alliance = getAllianceWith(item.id);
            const isActive = alliance?.status === 'ACTIVE';
            const isIncoming = alliance?.status === 'PENDING' && alliance.requested_by !== user?.id;
            const isOutgoing = alliance?.status === 'PENDING' && alliance.requested_by === user?.id;

            return (
              <View style={styles.card}>
                <TouchableOpacity style={{ flex: 1 }} onPress={() => handleViewAlly(item)} activeOpacity={0.7}>
                  <View style={styles.connTop}>
                    <View style={styles.avatar}>
                      <Icon name="briefcase-outline" size={22} color="#5B21FF" />
                    </View>
                    <View style={styles.connInfo}>
                      <Text style={styles.name}>{item.business_name || item.name}</Text>
                      <Text style={styles.desc} numberOfLines={1}>
                        {[item.business_name && item.name, formatRegions(item.main_region), feeText(item.fee_per_session) && `1회 ${feeText(item.fee_per_session)}`].filter(Boolean).join(' · ')}
                      </Text>
                      {!!directory?.[item.id] && (
                        <Text style={styles.desc}>
                          회원 {directory[item.id].total}명 · 남 {directory[item.id].male} · 여 {directory[item.id].female}
                          {composing && matchCount(item) !== null ? <Text style={styles.fMatch}>  조건에 맞는 회원 {matchCount(item)}명</Text> : null}
                        </Text>
                      )}
                      {(() => {
                        const fit = fitOf(item);
                        if (!fit) return null;
                        return (
                          <View style={styles.fitRow}>
                            <Text style={[styles.fitBadge, fit.label === '잘 맞아요' ? styles.fitGood : fit.label === '덜 맞아요' ? styles.fitLow : styles.fitMid]}>궁합 {Math.round(fit.score * 100)}점</Text>
                            <TouchableOpacity onPress={() => setFitInfoOpen(true)} hitSlop={10} accessibilityLabel="궁합 점수 설명">
                              <Text style={styles.fitInfo}>ⓘ</Text>
                            </TouchableOpacity>
                            {!!fit.reasons.length && <Text style={styles.fitWhy} numberOfLines={1}>{fit.reasons.slice(0, 2).join(' · ')}</Text>}
                          </View>
                        );
                      })()}
                      {rulesAvail && !alliance && !!rulesSummary(rulesMap[item.id] || DEFAULT_ALLY_RULES, regionsOf(item.main_region)) && (
                        <IconText name="shield-checkmark-outline" style={styles.cardRules} numberOfLines={1}>받는 조건: {rulesSummary(rulesMap[item.id] || DEFAULT_ALLY_RULES, regionsOf(item.main_region))}</IconText>
                      )}
                      {isIncoming ? (
                        <IconText name="people-circle-outline" style={styles.incomingLink}>동맹 요청 받음 · 소개 보기 <Chevron dir="right" size={15} /></IconText>
                      ) : (
                        <Text style={styles.desc}>{isActive ? '동맹 중 · ' : ''}프로필 보기 <Chevron dir="right" size={15} /></Text>
                      )}
                    </View>
                  </View>
                </TouchableOpacity>

                <View style={styles.meta}>
                  {isActive ? (
                    <>
                      <TouchableOpacity
                        style={styles.chatBtn}
                        onPress={() => router.push({ pathname: '/chat', params: { with: item.id, name: item.name } })}
                      >
                        <IconText name="chatbubble-outline" text="채팅" style={styles.chatBtnText} />
                      </TouchableOpacity>
                      <TouchableOpacity
                        style={[styles.rejectBtn, allianceProcessingId === alliance.id && styles.buttonDisabled]}
                        onPress={async () => {
                          const counts = await countAllianceMatches(alliance.connector_1_id, alliance.connector_2_id);
                          if (await confirm({ title: '동맹을 해지할까요?', message: terminateMessage(counts), confirmText: '해지', destructive: true })) handleTerminateAlliance(alliance.id);
                        }}
                        disabled={allianceProcessingId !== null}
                      >
                        <Text style={styles.rejectBtnText}>{allianceProcessingId === alliance.id ? '처리 중...' : '동맹 해지'}</Text>
                      </TouchableOpacity>
                    </>
                  ) : isIncoming ? (
                    <>
                      <TouchableOpacity
                        style={styles.chatBtn}
                        onPress={() => router.push({ pathname: '/chat', params: { with: item.id, name: item.name } })}
                        accessibilityLabel="동맹 요청한 파트너와 채팅"
                      >
                        <IconText name="chatbubble-outline" text="채팅" style={styles.chatBtnText} />
                      </TouchableOpacity>
                      <TouchableOpacity
                        style={[styles.approveBtn, allianceProcessingId === alliance.id && styles.buttonDisabled]}
                        onPress={() => handleAcceptAlliance(alliance.id)}
                        disabled={allianceProcessingId !== null}
                      >
                        <Text style={styles.approveBtnText}>{allianceProcessingId === alliance.id ? '처리 중...' : '동맹 수락'}</Text>
                      </TouchableOpacity>
                      <TouchableOpacity
                        style={[styles.rejectBtn, allianceProcessingId === alliance.id && styles.buttonDisabled]}
                        onPress={() => handleTerminateAlliance(alliance.id)}
                        disabled={allianceProcessingId !== null}
                      >
                        <Text style={styles.rejectBtnText}>거절</Text>
                      </TouchableOpacity>
                    </>
                  ) : isOutgoing && isStale(alliance) ? (
                    // 7일 넘게 답이 없는 요청: 한 번 다시 알리거나 취소한다
                    <>
                      <Text style={styles.staleText}>아직 답이 없어요</Text>
                      {reminded[alliance.id] ? (
                        <Text style={styles.approvedStatusBadge}>다시 알림 보냄</Text>
                      ) : (
                        <TouchableOpacity
                          style={[styles.chatBtn, remindingId === alliance.id && styles.buttonDisabled]}
                          onPress={() => remindAlliance(alliance, item.id)}
                          disabled={remindingId !== null}
                          accessibilityLabel="동맹 요청 다시 알리기"
                        >
                          {remindingId === alliance.id ? <ActivityIndicator size="small" color="#5B21FF" /> : <IconText name="notifications-outline" text="다시 알리기" style={styles.chatBtnText} />}
                        </TouchableOpacity>
                      )}
                      <TouchableOpacity
                        style={[styles.rejectBtn, allianceProcessingId === alliance.id && styles.buttonDisabled]}
                        onPress={() => handleTerminateAlliance(alliance.id)}
                        disabled={allianceProcessingId !== null}
                        accessibilityLabel="동맹 요청 취소"
                      >
                        <Text style={styles.rejectBtnText}>요청 취소</Text>
                      </TouchableOpacity>
                    </>
                  ) : isOutgoing ? (
                    <>
                      <Text style={styles.approvedStatusBadge}>요청됨</Text>
                      <TouchableOpacity
                        style={styles.chatBtn}
                        onPress={() => router.push({ pathname: '/chat', params: { with: item.id, name: item.name } })}
                        accessibilityLabel="동맹 요청한 파트너와 채팅"
                      >
                        <IconText name="chatbubble-outline" text="채팅" style={styles.chatBtnText} />
                      </TouchableOpacity>
                      <TouchableOpacity
                        style={[styles.rejectBtn, allianceProcessingId === alliance.id && styles.buttonDisabled]}
                        onPress={() => handleTerminateAlliance(alliance.id)}
                        disabled={allianceProcessingId !== null}
                      >
                        <Text style={styles.rejectBtnText}>취소</Text>
                      </TouchableOpacity>
                    </>
                  ) : blockOf(item) ? (
                    // 상대가 정한 조건에 안 맞음: 무엇이 모자란지 보여 주고, 누르면 한 번 더 알려 준다
                    <TouchableOpacity style={styles.blockedBtn} onPress={() => showBlock(blockOf(item)!)} accessibilityLabel={blockOf(item)!.text}>
                      <Text style={styles.blockedBtnText} numberOfLines={1}>{blockOf(item)!.text}</Text>
                    </TouchableOpacity>
                  ) : (
                    <TouchableOpacity
                      style={[styles.approveBtn, allianceProcessingId === item.id && styles.buttonDisabled]}
                      onPress={() => { setRequestNote(DEFAULT_NOTE); setRequestTarget({ id: item.id, name: item.business_name || item.name || '파트너' }); }}
                      disabled={allianceProcessingId !== null}
                    >
                      <Text style={styles.approveBtnText}>{allianceProcessingId === item.id ? '처리 중...' : '동맹 요청'}</Text>
                    </TouchableOpacity>
                  )}
                </View>
              </View>
            );
          }}
        />
      )}

      {/* 궁합 점수 설명 */}
      <BottomSheet visible={fitInfoOpen} onClose={() => setFitInfoOpen(false)} title="궁합 점수란?">
        <View style={{ gap: 12, paddingBottom: 8 }}>
          <Text style={styles.fitInfoLead}>내 회원과 상대 파트너의 회원이 서로 소개하기에 얼마나 잘 맞는지 100점 만점으로 보여줘요</Text>
          {[
            ['또래 이성 회원', '30점', '내 회원과 같은 나이대의 상대 이성 회원이 많을수록'],
            ['지역', '30점', '회원들이 사는 지역이 겹칠수록'],
            ['나이대', '20점', '내 남성 ↔ 상대 여성, 내 여성 ↔ 상대 남성의 나이대가 가까울수록'],
            ['남녀 균형', '20점', '내 회원이 상대 파트너 회원 중에서 이성을 찾을 수 있을수록 (내 회원 수 기준)'],
          ].map(([k, pt, d]) => (
            <View key={k} style={styles.fitInfoRow}>
              <View style={{ flex: 1 }}>
                <Text style={styles.fitInfoKey}>{k}</Text>
                <Text style={styles.fitInfoDesc}>{d}</Text>
              </View>
              <Text style={styles.fitInfoPt}>{pt}</Text>
            </View>
          ))}
          <View style={styles.fitInfoScale}>
            <Text style={styles.fitInfoDesc}><Text style={[styles.fitBadge, styles.fitGood]}>60점 이상</Text>  잘 맞아요</Text>
            <Text style={styles.fitInfoDesc}><Text style={[styles.fitBadge, styles.fitMid]}>35~59점</Text>  괜찮아요</Text>
            <Text style={styles.fitInfoDesc}><Text style={[styles.fitBadge, styles.fitLow]}>34점 이하</Text>  덜 맞아요</Text>
          </View>
          <Text style={styles.fitInfoNote}>회원이 적어 공개되지 않은 정보는 빼고, 알 수 있는 정보만으로 계산해요</Text>
        </View>
      </BottomSheet>

      {/* 회원 풀 통계 바텀시트 */}
      <BottomSheet push visible={!!selectedAlly} onClose={() => setSelectedAlly(null)} title={selectedAlly?.business_name || selectedAlly?.name || '파트너 소개'}>
            <View>
              <View style={styles.modalHeader}>
                <View style={styles.modalAvatar}>
                  <Icon name="briefcase-outline" size={38} color="#5B21FF" />
                </View>
                <Text style={styles.modalTitle}>{selectedAlly?.name}</Text>
              </View>

              {/* 받은 동맹 요청: 한마디와 함께 여기서 바로 수락하거나 채팅으로 물어본다 */}
              {(() => {
                const a = selectedAlly ? getAllianceWith(selectedAlly.id) : null;
                if (!a || a.status !== 'PENDING' || a.requested_by === user?.id) return null;
                const busy = allianceProcessingId === a.id;
                return (
                  <View style={styles.reqBox}>
                    <IconText name="people-circle-outline" style={styles.reqTitle}>나에게 동맹을 요청했어요</IconText>
                    {allyNote === undefined ? (
                      <ActivityIndicator color="#5B21FF" style={{ marginVertical: 6, alignSelf: 'flex-start' }} />
                    ) : allyNote ? (
                      <Text style={styles.reqNote}>“{allyNote}”</Text>
                    ) : null}
                    <TouchableOpacity
                      style={[styles.noteSendBtn, { marginTop: 10 }, allianceProcessingId !== null && styles.buttonDisabled]}
                      disabled={allianceProcessingId !== null}
                      onPress={() => handleAcceptAlliance(a.id)}
                      accessibilityLabel="동맹 수락"
                    >
                      {busy ? <ActivityIndicator color="#fff" /> : <Text style={styles.noteSendText}>동맹 수락</Text>}
                    </TouchableOpacity>
                    <TouchableOpacity
                      style={styles.reqChat}
                      onPress={() => { const t = selectedAlly; setSelectedAlly(null); router.push({ pathname: '/chat', params: { with: t.id, name: t.name } }); }}
                      accessibilityLabel="채팅으로 물어보기"
                    >
                      <IconText name="chatbubble-outline" text="먼저 채팅으로 물어보기" style={styles.reqChatText} />
                    </TouchableOpacity>
                  </View>
                );
              })()}

              {/* 연결자 기본 정보: 통계를 불러오지 못해도 항상 보여준다 */}
              <View style={styles.modalSection}>
                <Text style={styles.modalSectionTitle}>파트너 정보</Text>
                {[
                  ['회사명', selectedAlly?.business_name],
                  ['주요 지역', formatRegions(selectedAlly?.main_region)],
                  ['회당 비용', feeText(selectedAlly?.fee_per_session)],
                  ['인증', selectedAlly?.verified ? '✓ 인증됨' : '미인증'],
                ].filter(([, value]) => !!value).map(([label, value]) => (
                  <View key={label} style={styles.infoRow}>
                    <Text style={styles.infoLabel}>{label}</Text>
                    <Text style={styles.infoValue}>{value || '-'}</Text>
                  </View>
                ))}
                {!!partnerIntro(selectedAlly) && (
                  <Text style={styles.serviceDesc}>{partnerIntro(selectedAlly)}</Text>
                )}
              </View>

              <View style={styles.modalSection}>
                <Text style={styles.modalSectionTitle}>회원 구성</Text>
                {loadingStats ? (
                  <ActivityIndicator size="large" color="#5B21FF" style={{ marginVertical: 40 }} />
                ) : !poolStats || poolStats.error ? (
                  <Text style={styles.placeholderText}>회원 구성을 불러오지 못했어요</Text>
                ) : (
                  <PartnerComposition ov={poolStats} />
                )}
              </View>

              {/* 동맹 전 미리보기: 어떤 회원이 있는지만 (사진 흐리게·이름 가림·자세한 프로필은 동맹 후) */}
              {selectedAlly && getAllianceWith(selectedAlly.id)?.status !== 'ACTIVE' && (
                <View style={styles.modalSection}>
                  <Text style={styles.modalSectionTitle}>회원 미리보기</Text>
                  {previewMembers === null ? (
                    <ActivityIndicator color="#5B21FF" style={{ marginVertical: 16 }} />
                  ) : previewMembers.length === 0 ? (
                    <Text style={styles.placeholderText}>아직 회원이 없어요</Text>
                  ) : (
                    <>
                      {previewMembers.slice(0, 30).map((m) => {
                        const g = m.gender === 'M' ? '남' : m.gender === 'F' ? '여' : null;
                        const head = [g, m.age ? `${m.age}세` : null, [m.location, m.district].filter(Boolean).join(' ')].filter(Boolean).join(' · ');
                        const body = [m.height ? `${m.height}cm` : null, m.body_type ? `${m.body_type} 체형` : null].filter(Boolean).join(' · ');
                        const work = [m.job, m.education].filter(Boolean).join(' · ');
                        const habits = [m.religion, m.smoking === '가끔' ? '흡연 가끔' : m.smoking, m.drinking && m.drinking !== '비음주' ? `음주 ${m.drinking}` : m.drinking].filter(Boolean);
                        return (
                          <View key={m.id} style={styles.previewCard} accessibilityLabel={`회원 ${head}`}>
                            <Avatar photoUrls={m.photo_urls} size={64} blur />
                            <View style={{ flex: 1, gap: 3 }}>
                              <Text style={styles.previewHead}>{head || '회원'}</Text>
                              {!!body && <IconText name="resize-outline" style={styles.previewInfo}>{body}</IconText>}
                              {!!work && <IconText name="briefcase-outline" style={styles.previewInfo} numberOfLines={1}>{work}</IconText>}
                              {habits.length > 0 && (
                                <View style={styles.previewChips}>
                                  {habits.map((h) => <Text key={h} style={styles.previewChip}>{h}</Text>)}
                                </View>
                              )}
                            </View>
                          </View>
                        );
                      })}
                      {previewMembers.length > 30 && <Text style={styles.previewMore}>외 {previewMembers.length - 30}명</Text>}
                    </>
                  )}
                </View>
              )}

              {/* 회원 프로필: 동맹을 맺은 파트너의 회원만 볼 수 있다 (회원 개인정보 보호) */}
              {(() => {
                const a = selectedAlly ? getAllianceWith(selectedAlly.id) : null;
                if (a?.status === 'ACTIVE') {
                  return (
                    <TouchableOpacity
                      style={styles.noteSendBtn}
                      onPress={() => { const t = selectedAlly; setSelectedAlly(null); router.push({ pathname: '/connectors', params: { tab: 'ally', allyOf: t.id } }); }}
                      accessibilityLabel="회원 프로필 보기"
                    >
                      <Text style={styles.noteSendText}>회원 프로필 보기 <Chevron dir="right" size={15} /></Text>
                    </TouchableOpacity>
                  );
                }
                if (a?.status === 'PENDING') return <IconText name="lock-closed-outline" style={styles.memberLock}>동맹을 맺으면 사진과 자세한 프로필을 볼 수 있어요</IconText>;
                const blk = selectedAlly ? blockOf(selectedAlly) : null;
                if (blk) {
                  return (
                    <View>
                      <IconText name="lock-closed-outline" style={styles.memberLock}>사진과 자세한 프로필은 동맹을 맺은 뒤 볼 수 있어요</IconText>
                      <TouchableOpacity style={[styles.blockedBtn, { alignSelf: 'stretch', paddingVertical: 14 }]} onPress={() => showBlock(blk)} accessibilityLabel={blk.text}>
                        <Text style={[styles.blockedBtnText, { textAlign: 'center' }]}>{blk.text}</Text>
                      </TouchableOpacity>
                    </View>
                  );
                }
                return (
                  <View>
                    <IconText name="lock-closed-outline" style={styles.memberLock}>사진과 자세한 프로필은 동맹을 맺은 뒤 볼 수 있어요</IconText>
                    <TouchableOpacity
                      style={styles.noteSendBtn}
                      onPress={() => { const t = selectedAlly; setSelectedAlly(null); setRequestNote(DEFAULT_NOTE); setRequestTarget({ id: t.id, name: t.business_name || t.name || '파트너' }); }}
                      accessibilityLabel="동맹 요청하기"
                    >
                      <Text style={styles.noteSendText}>동맹 요청하기</Text>
                    </TouchableOpacity>
                  </View>
                );
              })()}
            </View>
      </BottomSheet>

      <BottomSheet visible={rulesOpen} onClose={() => setRulesOpen(false)} title="동맹 받는 조건">
        <Text style={styles.noteHint}>조건에 맞는 파트너만 나에게 동맹을 요청할 수 있어요. 이미 맺은 동맹과 받은 요청은 그대로예요.</Text>
        <View style={!rulesDraft.accepting && { opacity: 0.4 }} pointerEvents={rulesDraft.accepting ? 'auto' : 'none'}>
          <Text style={styles.fLabel}>회원 수</Text>
          <View style={styles.fRow}>
            {MIN_MEMBER_OPTIONS.map((n) => chip(n ? `${n}명 이상` : '상관없음', rulesDraft.minMembers === n, () => setRulesDraft({ ...rulesDraft, minMembers: n })))}
          </View>
          <Text style={styles.fLabel}>지역</Text>
          <View style={styles.fRow}>
            {chip('상관없음', !rulesDraft.sameRegion, () => setRulesDraft({ ...rulesDraft, sameRegion: false }))}
            {chip(myRegions.length ? `${myRegions.join('·')} 파트너만` : '내 활동 지역과 겹치는 파트너만', rulesDraft.sameRegion, () => setRulesDraft({ ...rulesDraft, sameRegion: true }))}
          </View>
        </View>
        <Text style={styles.fLabel}>동맹 요청 받기</Text>
        <View style={styles.fRow}>
          {chip('받기', rulesDraft.accepting, () => setRulesDraft({ ...rulesDraft, accepting: true }))}
          {chip('잠시 안 받기', !rulesDraft.accepting, () => setRulesDraft({ ...rulesDraft, accepting: false }))}
        </View>
        <Text style={styles.rulesPreview}>
          {rulesDraft.accepting ? `지금 조건이면 다른 파트너 ${otherConnectors.length}곳 중 ${draftPassCount}곳이 요청할 수 있어요` : '지금은 새 동맹 요청을 받지 않아요'}
        </Text>
        <TouchableOpacity style={[styles.noteSendBtn, savingRules && styles.buttonDisabled]} onPress={saveRules} disabled={savingRules} accessibilityLabel="동맹 받는 조건 저장">
          {savingRules ? <ActivityIndicator color="#fff" /> : <Text style={styles.noteSendText}>저장하기</Text>}
        </TouchableOpacity>
      </BottomSheet>

      <BottomSheet visible={!!justAllied} onClose={() => setJustAllied(null)} title="동맹을 맺었어요">
        <Text style={styles.alliedBody}>
          {justAllied?.name}님과 서로의 회원을 소개할 수 있어요.{'\n'}
          {justAllied?.count === undefined ? '동맹 회원을 세는 중이에요…' : justAllied.count ? `지금 동맹 회원 ${justAllied.count}명을 볼 수 있어요.` : '아직 상대 회원이 없어요. 회원이 생기면 동맹 회원에 보여요.'}
        </Text>
        <TouchableOpacity
          style={styles.noteSendBtn}
          onPress={() => { setJustAllied(null); router.push({ pathname: '/connectors', params: { tab: 'ally' } }); }}
          accessibilityLabel="동맹 회원 보기"
        >
          <Text style={styles.noteSendText}>동맹 회원 보기</Text>
        </TouchableOpacity>
      </BottomSheet>

      <BottomSheet visible={!!requestTarget} onClose={() => setRequestTarget(null)} title={`${requestTarget?.name ?? ''}님께 동맹 요청`}>
        <Text style={styles.noteHint}>짧은 인사를 함께 보내요. 받은 분은 채팅으로 답할 수 있어요</Text>
        <TextInput
          style={styles.noteInput}
          value={requestNote}
          onChangeText={(t) => setRequestNote(t.slice(0, 200))}
          multiline
          placeholder="간단한 인사를 적어 주세요"
          placeholderTextColor="#A8A4AE"
          accessibilityLabel="동맹 요청 한마디"
        />
        <Text style={styles.noteCount}>{requestNote.length}/200</Text>
        <TouchableOpacity
          style={[styles.noteSendBtn, allianceProcessingId !== null && styles.buttonDisabled]}
          disabled={allianceProcessingId !== null}
          onPress={async () => {
            const t = requestTarget;
            if (!t) return;
            await handleRequestAlliance(t.id, requestNote);
            setRequestTarget(null);
          }}
          accessibilityLabel="동맹 요청 보내기"
        >
          {allianceProcessingId !== null ? <ActivityIndicator color="#fff" /> : <Text style={styles.noteSendText}>동맹 요청 보내기</Text>}
        </TouchableOpacity>
      </BottomSheet>
    </View>
  );
}

const styles = StyleSheet.create({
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
  title: {
    fontSize: 18,
    fontWeight: '700',
    color: '#322F38',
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
  searchWrap: { paddingHorizontal: 20, paddingTop: 4, paddingBottom: 8 },
  listHead: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', gap: 8, marginBottom: 8 },
  listHeadTitle: { flexShrink: 1, fontSize: 13, fontWeight: '700', color: '#322F38' },
  fToggle: { borderWidth: 1, borderColor: '#E4E1EA', borderRadius: 10, paddingHorizontal: 14, minHeight: 38, justifyContent: 'center' },
  fToggleOn: { borderColor: '#5B21FF', backgroundColor: '#F1ECFF' },
  fToggleText: { fontSize: 14, color: '#65626B' },
  fToggleTextOn: { color: '#5B21FF', fontWeight: '600' },
  fBox: { paddingHorizontal: 20, paddingBottom: 8, gap: 6 },
  fLabel: { fontSize: 12, color: '#8F8C95', marginTop: 4 },
  fRow: { flexDirection: 'row', flexWrap: 'wrap', alignItems: 'center', gap: 6 },
  fChip: { borderWidth: 1, borderColor: '#E1DEE7', borderRadius: 16, paddingHorizontal: 12, minHeight: 34, justifyContent: 'center' },
  fChipOn: { borderColor: '#5B21FF', backgroundColor: '#F1ECFF' },
  fChipText: { fontSize: 13, color: '#65626B' },
  fChipTextOn: { color: '#5B21FF', fontWeight: '600' },
  fDivider: { width: 1, height: 18, backgroundColor: '#E6E3EC', marginHorizontal: 2 },
  fReset: { fontSize: 12, color: '#736F7A', textDecorationLine: 'underline' },
  fFoot: { fontSize: 12, color: '#8F8C95', textAlign: 'center', marginTop: 12 },
  fMatch: { color: '#5B21FF', fontWeight: '600' },
  fitInfo: { fontSize: 13, color: '#736F7A', fontWeight: '700' },
  fLabelRow: { flexDirection: 'row', alignItems: 'center', gap: 6, marginTop: 4 },
  fitInfoLead: { fontSize: 14, color: '#322F38', lineHeight: 20 },
  fitInfoRow: { flexDirection: 'row', alignItems: 'center', gap: 12, paddingVertical: 8, borderBottomWidth: 1, borderBottomColor: '#F1EFF4' },
  fitInfoKey: { fontSize: 14, fontWeight: '700', color: '#322F38' },
  fitInfoDesc: { fontSize: 12, color: '#6E6A75', marginTop: 2, lineHeight: 18 },
  fitInfoPt: { fontSize: 14, fontWeight: '700', color: '#5B21FF' },
  fitInfoScale: { gap: 6, backgroundColor: '#F8F7FA', borderRadius: 10, padding: 12 },
  fitInfoNote: { fontSize: 12, color: '#736F7A', lineHeight: 18 },
  fitRow: { flexDirection: 'row', alignItems: 'center', gap: 6, marginTop: 4 },
  fitBadge: { fontSize: 11, fontWeight: '700', paddingHorizontal: 6, paddingVertical: 2, borderRadius: 6, overflow: 'hidden' },
  fitGood: { color: '#5B21FF', backgroundColor: '#F1ECFF' },
  fitMid: { color: '#54515A', backgroundColor: '#F1EFF4' },
  fitLow: { color: '#736F7A', backgroundColor: '#F7F6F9' },
  fitWhy: { flex: 1, fontSize: 11, color: '#6E6A75' },
  search: { borderWidth: 1, borderColor: '#E6E3EC', borderRadius: 12, paddingHorizontal: 14, minHeight: 46, fontSize: 16, color: '#18151E', backgroundColor: '#fff' },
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
  avatar: {
    width: 44,
    height: 44,
    borderRadius: 12,
    backgroundColor: '#F1ECFF',
    justifyContent: 'center',
    alignItems: 'center',
  },
  avatarText: {
    fontSize: 20,
  },
  connInfo: {
    flex: 1,
  },
  name: {
    fontSize: 13,
    fontWeight: '700',
    color: '#322F38',
  },
  desc: {
    fontSize: 11,
    color: '#736F7A',
  },
  meta: {
    flexDirection: 'row',
    justifyContent: 'space-between',
  },
  buttonDisabled: {
    opacity: 0.6,
  },
  previewCard: { flexDirection: 'row', alignItems: 'flex-start', gap: 12, padding: 12, borderWidth: 1, borderColor: '#EEEBF3', borderRadius: 12, marginBottom: 8 },
  previewHead: { fontSize: 15, fontWeight: '700', color: '#1A1820' },
  previewInfo: { fontSize: 13, color: '#4A4651' },
  previewChips: { flexDirection: 'row', flexWrap: 'wrap', gap: 4, marginTop: 2 },
  previewChip: { fontSize: 12, color: '#736F7A', backgroundColor: '#F4F2F7', borderRadius: 10, paddingHorizontal: 8, paddingVertical: 2, overflow: 'hidden' },
  previewMore: { fontSize: 12, color: '#736F7A', textAlign: 'center', marginTop: 8 },
  myRulesLine: { fontSize: 12, color: '#736F7A', marginTop: 3 },
  cardRules: { fontSize: 12, color: '#736F7A', marginTop: 2 },
  blockedBtn: { backgroundColor: '#F1EFF4', borderRadius: 6, paddingHorizontal: 12, paddingVertical: 7, flexShrink: 1 },
  blockedBtnText: { fontSize: 12, fontWeight: '600', color: '#736F7A' },
  rulesPreview: { fontSize: 13, color: '#5B21FF', fontWeight: '600', marginTop: 14, marginBottom: 12 },
  memberLock: { fontSize: 13, color: '#736F7A', textAlign: 'center', marginBottom: 10 },
  fitFew: { fontSize: 12, color: '#736F7A', marginTop: 2 },
  alliedBody: { fontSize: 15, color: '#4A4651', lineHeight: 22, marginBottom: 16 },
  staleText: { fontSize: 12, color: '#736F7A', alignSelf: 'center' },
  incomingLink: { fontSize: 13, fontWeight: '600', color: '#5B21FF', marginTop: 2 },
  reqBox: { backgroundColor: '#F6F3FF', borderRadius: 12, padding: 14, marginBottom: 16 },
  reqTitle: { fontSize: 15, fontWeight: '700', color: '#1A1820' },
  reqNote: { fontSize: 14, color: '#4A4651', marginTop: 8, lineHeight: 20 },
  reqChat: { alignItems: 'center', paddingVertical: 12, marginTop: 4 },
  reqChatText: { fontSize: 14, fontWeight: '600', color: '#736F7A' },
  noteHint: { fontSize: 13, color: '#736F7A', marginBottom: 10 },
  noteInput: {
    minHeight: 96, borderWidth: 1, borderColor: '#E5E2EA', borderRadius: 10,
    padding: 12, fontSize: 15, color: '#1A1820', textAlignVertical: 'top',
  },
  noteCount: { fontSize: 12, color: '#A8A4AE', textAlign: 'right', marginTop: 4, marginBottom: 12 },
  noteSendBtn: { backgroundColor: '#5B21FF', borderRadius: 12, paddingVertical: 14, alignItems: 'center' },
  noteSendText: { fontSize: 16, fontWeight: '700', color: '#fff' },
  chatBtn: {
    backgroundColor: '#F1ECFF',
    paddingHorizontal: 12,
    paddingVertical: 6,
    borderRadius: 6,
  },
  chatBtnText: {
    fontSize: 12,
    fontWeight: '600',
    color: '#5B21FF',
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
  approvedStatusBadge: {
    fontSize: 14,
    fontWeight: '600',
    color: '#5B21FF',
  },
  modalHeader: {
    alignItems: 'center',
    marginBottom: 30,
  },
  modalAvatar: {
    width: 80,
    height: 80,
    borderRadius: 40,
    backgroundColor: '#F1ECFF',
    justifyContent: 'center',
    alignItems: 'center',
    marginBottom: 12,
  },
  modalAvatarText: {
    fontSize: 40,
  },
  modalTitle: {
    fontSize: 20,
    fontWeight: '700',
    color: '#322F38',
  },
  serviceDesc: {
    fontSize: 13,
    lineHeight: 19,
    color: '#54515A',
    marginTop: 10,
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
  matchDate: {
    fontSize: 11,
    color: '#736F7A',
  },
});

// 두 파트너 사이 동맹 매칭: 상대 동의 대기(해지하면 취소) / 회원에게 넘어간 진행 중(끝까지 진행)
async function countAllianceMatches(c1: string, c2: string) {
  const { data } = await supabase
    .from('match_requests')
    .select('status, settlement_completed, connector_1_consented, connector_2_consented, connector_1_id, connector_2_id')
    .in('connector_1_id', [c1, c2])
    .in('connector_2_id', [c1, c2])
    .neq('status', 'rejected');
  const rows = (data || []).filter((m: any) => m.connector_1_id !== m.connector_2_id && !m.settlement_completed);
  const ongoing = rows.filter((m: any) => m.connector_1_consented && m.connector_2_consented).length;
  return { waiting: rows.length - ongoing, ongoing };
}

function terminateMessage({ waiting, ongoing }: { waiting: number; ongoing: number }) {
  const lines = ['해지하면 서로의 회원을 더 이상 볼 수 없어요.'];
  if (waiting > 0) lines.push(`상대 동의를 기다리는 제안 ${waiting}건은 취소돼요.`);
  if (ongoing > 0) lines.push(`회원에게 넘어간 매칭 ${ongoing}건은 끝까지 진행돼요.`);
  return lines.join('\n');
}
