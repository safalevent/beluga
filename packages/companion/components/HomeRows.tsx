import { router } from 'expo-router';
import { BellRing, Eye, Gauge, Workflow, X } from 'lucide-react-native';
import { type ReactNode, useState } from 'react';
import { View } from 'react-native';
import { kv } from '../lib/kv';
import type { ConvSummary, HomeView, PlansView, UsageView } from '../lib/link/protocol';
import { permission } from '../lib/notifications';
import { askBatteryUnrestricted, batteryUnrestricted, setStay, stayAvailable, stayOn } from '../lib/stay';
import { store } from '../lib/store';
import { color } from '../lib/theme';
import type { IconLike } from './AgentMark';
import { AgentDots, convHref, statusIcon, StepTicker } from './Conv';
import { ProjectMark } from './ProjectMark';
import { Card, Hairline, IconBadge, Press, T, type Tone } from './ui';

/** Home's rows: one card per block, one line and a half per thing, the whole row a tap. */

type On = { readonly id: string; readonly name: string };

export function RowCard({ children }: { readonly children: readonly ReactNode[] }) {
  return (
    <Card style={{ marginHorizontal: 16, overflow: 'hidden' }}>
      {children.filter(Boolean).map((row, i) => (
        <View key={i}>
          {i ? <Hairline style={{ marginLeft: 60 }} /> : null}
          {row}
        </View>
      ))}
    </Card>
  );
}

export function HomeRow({ lead, title, line, right, onPress }: { readonly lead: ReactNode; readonly title: string; readonly line: ReactNode; readonly right?: ReactNode; readonly onPress: () => void }) {
  return (
    <Press onPress={onPress} accessibilityLabel={title} style={{ flexDirection: 'row', alignItems: 'center', gap: 12, minHeight: 64, paddingVertical: 11, paddingHorizontal: 14 }}>
      <View style={{ width: 34, alignItems: 'center' }}>{lead}</View>
      <View style={{ flex: 1, minWidth: 0, gap: 2 }}>
        <T v="body" numberOfLines={1} style={{ fontWeight: '500' }}>
          {title}
        </T>
        {typeof line === 'string' ? (
          <T v="caption" numberOfLines={1}>
            {line}
          </T>
        ) : (
          line
        )}
      </View>
      {right}
    </Press>
  );
}

const markOf = (c: ConvSummary, Icon: IconLike, tone: Tone) => (c.project && c.projectId ? <ProjectMark name={c.project} icon={c.icon} size={34} /> : <IconBadge Icon={Icon} tone={tone} size={34} />);

/** An agent at work: what it's doing now, ticking over. */
export function RunningRow({ c, on }: { readonly c: ConvSummary; readonly on?: On }) {
  const st = statusIcon(c.status);
  return (
    <HomeRow
      lead={markOf(c, st.Icon, st.tone)}
      title={c.title}
      line={c.last ? <StepTicker step={c.last} size={12.5} /> : (on?.name ?? c.project ?? 'Working')}
      right={c.agents ? <AgentDots count={c.agents} /> : undefined}
      onPress={() => router.push(convHref(c.topic, on?.id) as never)}
    />
  );
}

export function PlanRow({ p }: { readonly p: PlansView['plans'][number] }) {
  const pct = p.total ? p.done / p.total : 0;
  return (
    <HomeRow
      lead={<IconBadge Icon={Workflow} tone="plain" size={34} />}
      title={p.title}
      line={
        <View style={{ flexDirection: 'row', alignItems: 'center', gap: 8 }}>
          <View style={{ flex: 1, height: 4, borderRadius: 2, backgroundColor: color.sunken, overflow: 'hidden' }}>
            <View style={{ width: `${pct * 100}%`, height: 4, borderRadius: 2, backgroundColor: color.text2 }} />
          </View>
          <T v="caption" style={{ fontVariant: ['tabular-nums'] }}>
            {p.done} of {p.total}
          </T>
        </View>
      }
      onPress={() => router.push(`/plan/${p.id}`)}
    />
  );
}

export function ReviewRow({ review }: { readonly review: NonNullable<HomeView['review']> }) {
  const one = review.count === 1 ? review.first : undefined;
  return <HomeRow lead={<IconBadge Icon={Eye} tone="plain" size={34} />} title={one ? one.title : `${review.count} tasks to review`} line={one ? `${one.key} · ready for your review` : 'Built, and waiting for your look'} onPress={() => router.push((one ? `/task/${encodeURIComponent(one.topic.slice(5))}` : '/tasks') as never)} />;
}

/** Your allowance in one quiet line; a tap opens all of it. */
export function UsageLine({ usage, onOpen }: { readonly usage: readonly UsageView[]; readonly onOpen: () => void }) {
  const main = usage[0];
  if (!main) return null;
  const words = main.windows.map((w) => `${w.label} ${Math.round(w.pct)}%`).join('   ');
  const high = main.windows.some((w) => w.pct >= 90);
  return (
    <Press onPress={onOpen} accessibilityLabel={`Usage: ${words || main.provider}`} hitSlop={8} style={{ flexDirection: 'row', alignItems: 'center', justifyContent: 'center', gap: 7, marginTop: 28, paddingVertical: 6 }}>
      <Gauge color={high ? color.error : color.text3} size={15} />
      <T v="caption" c={high ? color.error : color.text3} style={{ fontVariant: ['tabular-nums'] }}>
        {words || main.provider}
      </T>
    </Press>
  );
}

/** Turn Stay connected on, with what it needs: Android's permission and its battery setting. */
export function turnStayOn(): void {
  setStay(true);
  store.staySet();
  void permission(true);
  if (!batteryUnrestricted()) askBatteryUnrestricted();
}

/** Offered once, while an agent works: that's when being told matters. Closed, it stays away (Settings has it). */
export function StayOffer({ busy }: { readonly busy: boolean }) {
  const [closed, setClosed] = useState(() => kv.get<boolean>('stay-offered') === true);
  if (closed || !busy || !stayAvailable() || stayOn() || store.getState().mode !== 'bare') return null;
  const close = () => {
    kv.set('stay-offered', true);
    setClosed(true);
  };
  return (
    <Card style={{ marginHorizontal: 16, marginTop: 20, paddingVertical: 12, paddingLeft: 14, paddingRight: 6, flexDirection: 'row', alignItems: 'center', gap: 12 }}>
      <BellRing color={color.text2} size={20} />
      <View style={{ flex: 1 }}>
        <T v="body" style={{ fontWeight: '500' }}>
          Get told when it finishes
        </T>
        <T v="caption">Keeps the link open. Uses more battery.</T>
      </View>
      <Press onPress={() => (turnStayOn(), close())} accessibilityRole="button" style={{ height: 34, paddingHorizontal: 14, borderRadius: 17, justifyContent: 'center', backgroundColor: color.primary }}>
        <T v="callout" c={color.onPrimary} style={{ fontWeight: '600' }}>
          Turn on
        </T>
      </Press>
      <Press onPress={close} accessibilityLabel="Not now" hitSlop={6} style={{ width: 30, height: 34, alignItems: 'center', justifyContent: 'center' }}>
        <X color={color.text3} size={16} />
      </Press>
    </Card>
  );
}
