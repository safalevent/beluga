import { Container } from 'lucide-react-native';
import { ScrollView, View } from 'react-native';
import { useComputerWords } from '../lib/hooks';
import type { ConvView } from '../lib/link/protocol';
import { color } from '../lib/theme';
import { Sheet } from './Sheet';
import { IconBadge, T, toneInk } from './ui';

/** What a chat and its project have in Docker (1.85, BLG-1840), as the desktop app's Docker tab lists it. Read only. */
type Containers = NonNullable<ConvView['docker']>;

export function dockerSummary(list: Containers | undefined): string {
  if (!list?.length) return '';
  const wrong = list.filter((c) => c.trouble).length;
  return [`${list.filter((c) => c.running).length} running of ${list.length}`, wrong ? `${wrong} with a problem` : ''].filter(Boolean).join(' · ');
}

export function DockerSheet({ list, visible, onClose }: { readonly list: Containers | undefined; readonly visible: boolean; readonly onClose: () => void }) {
  const w = useComputerWords();
  return (
    <Sheet
      visible={visible && Boolean(list?.length)}
      onDismiss={onClose}
      header={
        <View style={{ paddingHorizontal: 20, paddingBottom: 12, flexDirection: 'row', alignItems: 'center', gap: 10 }}>
          <IconBadge Icon={Container} tone="sky" size={32} />
          <View style={{ flex: 1 }}>
            <T v="title" style={{ fontSize: 20 }}>
              Docker
            </T>
            <T v="caption">Start, stop and read logs on {w.your}.</T>
          </View>
        </View>
      }
    >
      <ScrollView contentContainerStyle={{ paddingHorizontal: 12, paddingBottom: 12, gap: 2 }}>
        {(list ?? []).map((c) => (
          <View key={c.id} style={{ flexDirection: 'row', alignItems: 'center', gap: 10, paddingVertical: 8, paddingHorizontal: 8 }}>
            <View style={{ width: 8, height: 8, borderRadius: 4, backgroundColor: c.trouble ? toneInk('rose') : c.running ? toneInk('mint') : color.text3 }} />
            <View style={{ flex: 1, minWidth: 0 }}>
              <T v="body" numberOfLines={1} style={{ fontWeight: '500' }}>
                {c.name}
              </T>
              <T v="caption" numberOfLines={2}>
                {[c.trouble ?? c.state, c.here ? 'this chat' : '', c.whose ?? ''].filter(Boolean).join(' · ')}
              </T>
            </View>
          </View>
        ))}
      </ScrollView>
    </Sheet>
  );
}
