import { Image } from 'expo-image';
import { useEffect, useState } from 'react';
import { ActivityIndicator, FlatList, PixelRatio, Pressable, ScrollView, useWindowDimensions, View } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { pdfPages } from '../modules/pdf-pages';
import { color } from '../lib/theme';
import { T } from './ui';

const GAP = 8;
/** Double-tap: this much bigger, to read small print, and back. */
const ZOOM = 2.2;
const DOUBLE_TAP_MS = 300;
/** Drawn this wide at most, whatever the screen and zoom. */
const MAX_WIDTH = 2400;

/** A PDF on Android (BLG-1978): its pages one under another, each drawn when it comes near; double-tap zooms. */
export function PdfPages({ uri, name, onError }: { readonly uri: string; readonly name: string; readonly onError: (why: string) => void }) {
  const { width: screen } = useWindowDimensions();
  const insets = useSafeAreaInsets();
  const [ratios, setRatios] = useState<readonly number[] | undefined>();
  const [zoomed, setZoomed] = useState(false);
  const [tapped, setTapped] = useState(0);
  useEffect(() => {
    let here = true;
    pdfPages.open(uri).then(
      (r) => here && (r.length ? setRatios(r) : onError('This PDF has no pages.')),
      (e: Error) => here && onError(e.message),
    );
    return () => void (here = false);
  }, [uri]);
  if (!ratios) return <ActivityIndicator color={color.text3} style={{ flex: 1 }} />;
  const width = Math.round(screen * (zoomed ? ZOOM : 1));
  const tap = () => {
    const now = Date.now();
    if (now - tapped < DOUBLE_TAP_MS) setZoomed((z) => !z);
    setTapped(now);
  };
  const tops = ratios.reduce<readonly number[]>((l, r) => [...l, l.at(-1)! + width * r + GAP], [0]);
  return (
    <ScrollView horizontal scrollEnabled={zoomed} showsHorizontalScrollIndicator={zoomed} style={{ flex: 1, backgroundColor: color.sunken }}>
      <FlatList
        style={{ width }}
        contentContainerStyle={{ paddingBottom: insets.bottom + GAP }}
        data={ratios}
        keyExtractor={(_, i) => String(i)}
        extraData={width}
        initialNumToRender={2}
        windowSize={5}
        getItemLayout={(_, i) => ({ index: i, offset: tops[i]!, length: tops[i + 1]! - tops[i]! })}
        renderItem={({ item, index }) => (
          <Pressable onPress={tap} accessibilityLabel={`${name}, page ${index + 1} of ${ratios.length}`} accessibilityHint="Double-tap to zoom">
            <Page uri={uri} page={index} width={width} height={width * item} />
          </Pressable>
        )}
      />
    </ScrollView>
  );
}

function Page({ uri, page, width, height }: { readonly uri: string; readonly page: number; readonly width: number; readonly height: number }) {
  const [drawn, setDrawn] = useState<string | undefined>();
  const [failed, setFailed] = useState(false);
  const pixels = Math.min(MAX_WIDTH, PixelRatio.getPixelSizeForLayoutSize(width));
  useEffect(() => {
    let here = true;
    pdfPages.draw(uri, page, pixels).then(
      (file) => here && (setDrawn(file), setFailed(false)),
      () => here && setFailed(true),
    );
    return () => void (here = false);
  }, [uri, page, pixels]);
  return (
    <View style={{ width, height, marginBottom: GAP, backgroundColor: '#fff', alignItems: 'center', justifyContent: 'center' }}>
      {drawn ? <Image source={{ uri: drawn }} style={{ width, height }} contentFit="fill" /> : failed ? <T v="caption">Page {page + 1} couldn’t be drawn</T> : <ActivityIndicator color={color.text3} />}
    </View>
  );
}
