import { readFileSync } from 'node:fs';
import path from 'node:path';
import type { Plugin } from 'esbuild';

/**
 * Providers a React component needs from well-known libraries, given to it without a wrapper:
 * a router, a query client, Radix's tooltip provider, a form, and the like. Which ones is read
 * from what the build put together (the packages in its metafile), so a component that never
 * uses React Query never loads it. The project's own wrapper (preview-wrapper.tsx) sits inside
 * them, so its providers win where both give one.
 */

export interface AutoProvider {
  /** The package whose use asks for it (its folder in node_modules). */
  readonly pkg: string;
  /** What it says in the frame's notes (and docs). */
  readonly label: string;
  /** Import lines (resolved from the component's folder), and the element that wraps `inner`. */
  readonly imports: readonly string[];
  readonly wrap: (inner: string) => string;
  /** Project code that already gives it (a component that renders its own router): never twice. */
  readonly givenBy?: RegExp;
  /** Code to run once before (a client made once per preview). */
  readonly setup?: string;
}

export const AUTO_PROVIDERS: readonly AutoProvider[] = [
  {
    pkg: 'react-router-dom',
    label: 'a router (MemoryRouter)',
    imports: [`import { MemoryRouter as __Router } from 'react-router-dom';`],
    wrap: (inner) => `h(__Router, null, ${inner})`,
    givenBy: /<(BrowserRouter|MemoryRouter|HashRouter|RouterProvider|Router)\b|create(Browser|Memory|Hash)Router\(/,
  },
  {
    pkg: 'react-router',
    label: 'a router (MemoryRouter)',
    imports: [`import { MemoryRouter as __Router2 } from 'react-router';`],
    wrap: (inner) => `h(__Router2, null, ${inner})`,
    givenBy: /<(BrowserRouter|MemoryRouter|HashRouter|RouterProvider|Router)\b|create(Browser|Memory|Hash)Router\(/,
  },
  {
    pkg: '@tanstack/react-query',
    label: 'a query client',
    imports: [`import { QueryClient as __QC, QueryClientProvider as __QCP } from '@tanstack/react-query';`],
    setup: `const __queries = new __QC({ defaultOptions: { queries: { retry: false, refetchOnWindowFocus: false }, mutations: { retry: false } } });`,
    wrap: (inner) => `h(__QCP, { client: __queries }, ${inner})`,
  },
  {
    pkg: '@radix-ui/react-tooltip',
    label: 'Radix’s tooltip provider',
    imports: [`import { Provider as __TipProvider } from '@radix-ui/react-tooltip';`],
    wrap: (inner) => `h(__TipProvider, { delayDuration: 200 }, ${inner})`,
  },
  {
    pkg: 'radix-ui',
    label: 'Radix’s tooltip provider',
    imports: [`import { Tooltip as __RadixTip } from 'radix-ui';`],
    wrap: (inner) => `h(__RadixTip.Provider, { delayDuration: 200 }, ${inner})`,
  },
  {
    pkg: 'react-hook-form',
    label: 'a form (react-hook-form)',
    imports: [`import { FormProvider as __FormProvider, useForm as __useForm } from 'react-hook-form';`],
    setup: `function __Form({ children }) { const methods = __useForm(); return h(__FormProvider, methods, children); }`,
    wrap: (inner) => `h(__Form, null, ${inner})`,
    givenBy: /<FormProvider\b|<Form\s+\{\.\.\.form\}/,
  },
  {
    pkg: 'nuqs',
    label: 'nuqs’s adapter (the address’s query)',
    imports: [`import { NuqsAdapter as __Nuqs } from 'nuqs/adapters/react';`],
    wrap: (inner) => `h(__Nuqs, null, ${inner})`,
    givenBy: /<NuqsAdapter\b/,
  },
  {
    pkg: '@mantine/core',
    label: 'Mantine’s provider',
    imports: [`import { MantineProvider as __Mantine } from '@mantine/core';`],
    wrap: (inner) => `h(__Mantine, null, ${inner})`,
  },
  {
    pkg: 'react-intl',
    label: 'an IntlProvider (English)',
    imports: [`import { IntlProvider as __Intl } from 'react-intl';`],
    wrap: (inner) => `h(__Intl, { locale: 'en', defaultLocale: 'en', messages: {}, onError: () => undefined }, ${inner})`,
  },
  {
    pkg: 'next-intl',
    label: 'next-intl (English, keys as text)',
    imports: [`import { NextIntlClientProvider as __NextIntl } from 'next-intl';`],
    wrap: (inner) => `h(__NextIntl, { locale: 'en', messages: {}, onError: () => undefined, getMessageFallback: ({ key }) => key }, ${inner})`,
  },
  {
    pkg: 'next-auth',
    label: 'a signed-in session (next-auth)',
    imports: [`import { SessionProvider as __Session } from 'next-auth/react';`],
    wrap: (inner) => `h(__Session, { session: { user: { name: 'Mia Chen', email: 'mia@example.com', image: null }, expires: '2099-01-01T00:00:00.000Z' }, refetchOnWindowFocus: false }, ${inner})`,
    givenBy: /<SessionProvider\b/,
  },
  {
    pkg: '@apollo/client',
    label: 'Apollo’s client (no server: queries stay loading)',
    imports: [`import { MockedProvider as __Apollo } from '@apollo/client/testing';`],
    wrap: (inner) => `h(__Apollo, { mocks: [], addTypename: false }, ${inner})`,
    givenBy: /<ApolloProvider\b|<MockedProvider\b/,
  },
  {
    // React Native / Expo: useSafeAreaInsets throws without it. Starting metrics draw it at once
    // (the web provider renders nothing until it has measured), with a phone's notch and home bar.
    pkg: 'react-native-safe-area-context',
    label: 'safe area insets (a phone’s notch and home bar)',
    imports: [`import { SafeAreaProvider as __SafeArea } from 'react-native-safe-area-context';`],
    setup: `const __safeAreaMetrics = { frame: { x: 0, y: 0, width: typeof window === 'undefined' ? 390 : window.innerWidth, height: typeof window === 'undefined' ? 844 : window.innerHeight }, insets: { top: 47, left: 0, right: 0, bottom: 34 } };`,
    wrap: (inner) => `h(__SafeArea, { initialMetrics: __safeAreaMetrics }, ${inner})`,
    givenBy: /<SafeAreaProvider\b/,
  },
];

/** The package an input path is in (`…/node_modules/@scope/name/…` → `@scope/name`). */
export function packageOfInput(input: string): string | undefined {
  const parts = input.split(/[\\/]/);
  const at = parts.lastIndexOf('node_modules');
  if (at < 0 || !parts[at + 1]) return undefined;
  return parts[at + 1]!.startsWith('@') ? `${parts[at + 1]}/${parts[at + 2] ?? ''}` : parts[at + 1];
}

/**
 * The providers a build needs: those whose package it put together, except where the project's
 * own files already give one. `inputs`: the metafile's (relative to `root`).
 */
export function providersFor(inputs: readonly string[], root: string): AutoProvider[] {
  const used = new Set(inputs.map(packageOfInput).filter((p): p is string => Boolean(p)));
  const own = inputs.filter((p) => !p.includes('node_modules') && !p.includes(':') && /\.[jt]sx?$/.test(p)).slice(0, 300);
  let text: string | undefined;
  const ownText = (): string => {
    if (text !== undefined) return text;
    text = own.map((p) => {
      try {
        return readFileSync(path.resolve(root, p), 'utf8');
      } catch {
        return '';
      }
    }).join('\n');
    return text;
  };
  const picked: AutoProvider[] = [];
  for (const p of AUTO_PROVIDERS) {
    if (!used.has(p.pkg)) continue;
    // One router: react-router-dom's when it's there (it re-exports react-router's).
    if (p.pkg === 'react-router' && used.has('react-router-dom')) continue;
    if (p.givenBy && p.givenBy.test(ownText())) continue;
    picked.push(p);
  }
  return picked;
}

/** The module that wraps a component in `list` (a component taking children), default-exported. */
export function providersModule(list: readonly AutoProvider[]): string {
  if (!list.length) return `export default null;`;
  const body = list.reduceRight((inner, p) => p.wrap(inner), 'children');
  return [`import { createElement as h } from 'react';`, ...list.flatMap((p) => p.imports), ...list.flatMap((p) => (p.setup ? [p.setup] : [])), `export default function BelugaProviders({ children }) { return ${body}; }`, `export const labels = ${JSON.stringify(list.map((p) => p.label))};`].join('\n');
}

/** Serves `beluga-auto-providers` from the current list (it changes once the first build shows what's used). */
export function providersPlugin(current: () => readonly AutoProvider[], resolveDir: string): Plugin {
  return {
    name: 'beluga-auto-providers',
    setup(build) {
      build.onResolve({ filter: /^beluga-auto-providers$/ }, () => ({ path: 'beluga-auto-providers', namespace: 'beluga-providers' }));
      build.onLoad({ filter: /.*/, namespace: 'beluga-providers' }, () => ({ contents: providersModule(current()), loader: 'js', resolveDir }));
    },
  };
}
