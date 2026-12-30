import { type ComponentType, type Ref, useRef } from 'react';
import { View } from 'react-native';
import { WebView, type WebViewMessageEvent, type WebViewNavigation, type WebViewProps } from 'react-native-webview';
import { heardFromPage, speechGone, useSpeechPage } from '../lib/tinyasr/engine';
import { speechPage } from '../lib/tinyasr/files';

// Its class's props are `WebViewProps & P` with P = undefined, which TypeScript reads as never.
const Web = WebView as unknown as ComponentType<WebViewProps & { ref?: Ref<WebView> }>;

/**
 * Where TinyASR runs on the phone (lib/tinyasr/engine.ts): a page of the app's own that nobody sees, there only while
 * something is written down. It reads the model's files beside it, and has no network.
 */
export function SpeechEngine() {
  const page = useSpeechPage();
  const web = useRef<WebView>(null);
  if (!page) return null;
  const { uri, folder } = speechPage();
  return (
    <View pointerEvents="none" accessibilityElementsHidden importantForAccessibility="no-hide-descendants" style={{ position: 'absolute', width: 1, height: 1, opacity: 0 }}>
      <Web
        key={page}
        ref={web}
        source={{ uri }}
        originWhitelist={['file://*']}
        onShouldStartLoadWithRequest={(r: WebViewNavigation) => r.url === uri}
        onMessage={(e: WebViewMessageEvent) => heardFromPage(e.nativeEvent.data, (m) => web.current?.injectJavaScript(`window.__tinyasr(${JSON.stringify(m)});true;`))}
        onError={() => speechGone()}
        onRenderProcessGone={() => speechGone()}
        onContentProcessDidTerminate={() => speechGone()}
        javaScriptEnabled
        domStorageEnabled={false}
        allowFileAccess
        allowFileAccessFromFileURLs
        allowingReadAccessToURL={folder}
        cacheEnabled={false}
      />
    </View>
  );
}
