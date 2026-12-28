import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterAll, describe, expect, it } from 'vitest';
import { detectTerminals } from '../src/terminal/import/detect.js';
import { archivedColor, archivedFont, parseBplist, parsePlist, parseToml, parseXmlPlist, parseYaml } from '../src/terminal/import/formats.js';
import { hexColor } from '../src/terminal/import/look.js';
import { parseGhostty } from '../src/terminal/import/parsers.js';

const b64 = (s: string): Uint8Array => new Uint8Array(Buffer.from(s, 'base64'));

// Terminal's own archives (NSKeyedArchiver, binary plists), from its "Clear Dark" profile.
const FONT = b64('YnBsaXN0MDDUAQIDBAUGBwpYJHZlcnNpb25ZJGFyY2hpdmVyVCR0b3BYJG9iamVjdHMSAAGGoF8QD05TS2V5ZWRBcmNoaXZlctEICVRyb290gAGkCwwVFlUkbnVsbNQNDg8QERITFFZOU1NpemVYTlNmRmxhZ3NWTlNOYW1lViRjbGFzcyNAKAAAAAAAABAQgAKAA18QFlNGTW9ub1Rlcm1pbmFsLVJlZ3VsYXLSFxgZGlokY2xhc3NuYW1lWCRjbGFzc2VzVk5TRm9udKIZG1hOU09iamVjdAgRGiQpMjdJTFFTWF5nbnd+hY6QkpStsr3GzdAAAAAAAAABAQAAAAAAAAAcAAAAAAAAAAAAAAAAAAAA2Q==');
const BG = b64('YnBsaXN0MDDUAQIDBAUGBwpYJHZlcnNpb25ZJGFyY2hpdmVyVCR0b3BYJG9iamVjdHMSAAGGoF8QD05TS2V5ZWRBcmNoaXZlctEICVRyb290gAGjCwwTVSRudWxs0w0ODxARElVOU1JHQlxOU0NvbG9yU3BhY2VWJGNsYXNzTxAsMC4wOTgzODc3MTE0NSAwLjExMzg3Nzc0NzYgMC4xNTI2MDI4MzggMC45NQAQAYAC0hQVFhdaJGNsYXNzbmFtZVgkY2xhc3Nlc1dOU0NvbG9yohYYWE5TT2JqZWN0CBEaJCkyN0lMUVNXXWRqd36tr7G2wcrS1QAAAAAAAAEBAAAAAAAAABkAAAAAAAAAAAAAAAAAAADe');
const RED = b64('YnBsaXN0MDDUAQIDBAUGBwpYJHZlcnNpb25ZJGFyY2hpdmVyVCR0b3BYJG9iamVjdHMSAAGGoF8QD05TS2V5ZWRBcmNoaXZlctEICVRyb290gAGjCwwTVSRudWxs0w0ODxARElVOU1JHQlxOU0NvbG9yU3BhY2VWJGNsYXNzTxAnMC43MDUwOTAwODI5IDAuMzM1NzE1NzMwMSAwLjI4MTE0OTA2NDMAEAKAAtIUFRYXWiRjbGFzc25hbWVYJGNsYXNzZXNXTlNDb2xvcqIWGFhOU09iamVjdAgRGiQpMjdJTFFTV11kand+qKqssbzFzdAAAAAAAAABAQAAAAAAAAAZAAAAAAAAAAAAAAAAAAAA2Q==');
const GREY = b64('YnBsaXN0MDDUAQIDBAUGFRhZJGFyY2hpdmVyWCRvYmplY3RzVCR0b3BYJHZlcnNpb25fEA9OU0tleWVkQXJjaGl2ZXKjBwgPVSRudWxs0wkKCwwNDlYkY2xhc3NcTlNDb2xvclNwYWNlV05TV2hpdGWAAhADRDAuNQDSEBESE1gkY2xhc3Nlc1okY2xhc3NuYW1lohMUV05TQ29sb3JYTlNPYmplY3TRFhdUcm9vdIABEgABhqAIERskKTJESE5VXGlxc3V6f4iTlp6nqq+xAAAAAAAAAQEAAAAAAAAAGQAAAAAAAAAAAAAAAAAAALY=');

const CATPPUCCIN = ['palette = 0=#45475a', 'palette = 1=#f38ba8', 'palette = 15=#a6adc8', 'background = 1e1e2e', 'foreground = cdd6f4', 'cursor-color = f5e0dc', 'selection-background = 585b70', 'selection-foreground = cdd6f4'].join('\n');
const LATTE = ['palette = 0=#5c5f77', 'background = eff1f5', 'foreground = 4c4f69'].join('\n');

describe('colours', () => {
  it('reads every way terminals write a colour', () => {
    expect(hexColor('#1E1E2E')).toBe('#1e1e2e');
    expect(hexColor('0x1e1e2e')).toBe('#1e1e2e');
    expect(hexColor('1e1e2e')).toBe('#1e1e2e');
    expect(hexColor("'#abc'")).toBe('#aabbcc');
    expect(hexColor('#1e1e2eff')).toBe('#1e1e2e');
    expect(hexColor('rgb:ff/80/00')).toBe('#ff8000');
    expect(hexColor('CellForeground')).toBeUndefined();
    expect(hexColor(12)).toBeUndefined();
  });
});

describe('formats', () => {
  it('reads binary plists and keyed archives (Terminal’s colours and font)', () => {
    expect(parseBplist(FONT)).toMatchObject({ $archiver: 'NSKeyedArchiver' });
    expect(archivedFont(FONT)).toEqual({ name: 'SFMonoTerminal-Regular', size: 12 });
    expect(archivedColor(BG)).toBe('#191d27');
    expect(archivedColor(RED)).toBe('#b45648');
    expect(archivedColor(GREY)).toBe('#808080');
    expect(archivedColor(new Uint8Array([1, 2, 3]))).toBeUndefined();
    expect(parseBplist(new TextEncoder().encode('not a plist at all, not even close to one'))).toBeUndefined();
  });

  it('reads XML plists, data and UIDs included', () => {
    const xml = `<?xml version="1.0" encoding="UTF-8"?><!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "x"><plist version="1.0"><dict>
      <key>name</key><string>A &amp; B</string><key>n</key><integer>3</integer><key>r</key><real>0.5</real>
      <key>t</key><true/><key>f</key><false/><key>e</key><string/><key>list</key><array><string>x</string><dict/></array>
      <key>data</key><data>aGk=</data><key>uid</key><dict><key>CF$UID</key><integer>2</integer></dict></dict></plist>`;
    expect(parseXmlPlist(xml)).toEqual({ name: 'A & B', n: 3, r: 0.5, t: true, f: false, e: '', list: ['x', {}], data: new Uint8Array([104, 105]), uid: { UID: 2 } });
    expect(parsePlist(new TextEncoder().encode(xml))).toMatchObject({ n: 3 });
    expect(parseXmlPlist('<plist><dict><key>a</key>')).toBeUndefined();
  });

  it('reads TOML: tables, dotted keys, arrays across lines, inline tables', () => {
    const t = parseToml(`# comment
      title = "x # not a comment"
      [font]
      size = 13.5
      normal = { family = "JetBrains Mono", style = 'Regular' }
      [colors.primary]
      background = '#1e1e2e' # trailing
      [general]
      import = [
        "~/.config/alacritty/themes/a.toml", # one
        'b.toml',
      ]
      [[keyboard.bindings]]
      key = "N"
      broken line here
      ok = true`);
    expect(t).toMatchObject({ title: 'x # not a comment', font: { size: 13.5, normal: { family: 'JetBrains Mono', style: 'Regular' } }, colors: { primary: { background: '#1e1e2e' } }, general: { import: ['~/.config/alacritty/themes/a.toml', 'b.toml'] }, keyboard: { bindings: [{ key: 'N', ok: true }] } });
  });

  it('reads block YAML: nested maps, lists, quoted colours', () => {
    const y = parseYaml(`# theme
name: "My Theme"
background: '#1e1e2e'
terminal_colors:
  normal:
    black: '#000000'   # black
    red: "#ff0000"
  bright:
    white: '#ffffff'
import:
  - one.yml
  - two.yml
size: 12`);
    expect(y).toEqual({ name: 'My Theme', background: '#1e1e2e', terminal_colors: { normal: { black: '#000000', red: '#ff0000' }, bright: { white: '#ffffff' } }, import: ['one.yml', 'two.yml'], size: 12 });
  });
});

describe('Ghostty', () => {
  const read = (name: string): string | undefined => (name === 'theme:Catppuccin Mocha' ? CATPPUCCIN : name === 'theme:Catppuccin Latte' ? LATTE : name === 'extra.conf' ? 'font-size = 15' : undefined);

  it('resolves the theme, and its own colours win over it', () => {
    const p = parseGhostty(['# mine', 'theme = Catppuccin Mocha', 'palette = 1 = #ff0000', 'font-family = ""', 'font-family = "JetBrains Mono"', 'font-family = Symbols Nerd Font', 'font-size = 14', 'cursor-style = bar', 'cursor-style-blink = false', 'macos-option-as-alt = left', 'adjust-cell-height = 10%', 'background-opacity = 0.9'].join('\n'), read);
    expect(p.look?.theme?.name).toBe('Catppuccin Mocha');
    expect(p.look?.theme?.colors).toMatchObject({ background: '#1e1e2e', foreground: '#cdd6f4', cursor: '#f5e0dc', selection: '#585b70', selectionText: '#cdd6f4' });
    expect(p.look?.theme?.colors.ansi.slice(0, 2)).toEqual(['#45475a', '#ff0000']);
    expect(p.look?.theme?.colors.ansi[15]).toBe('#a6adc8');
    expect(p.look?.theme?.colors.ansi[5]).toBeNull();
    expect(p.look).toMatchObject({ font: 'JetBrains Mono', fontSize: 14, cursor: 'bar', cursorBlink: false, optionMeta: true, lineHeight: 1.3 });
    expect(p.notes).toEqual(['A see-through background stays solid in Beluga.']);
  });
});

describe('detecting the terminals on a Mac', () => {
  const home = mkdtempSync(path.join(os.tmpdir(), 'beluga-term-import-'));
  afterAll(() => rmSync(home, { recursive: true, force: true }));
  const put = (rel: string, body: string | Uint8Array): void => {
    const file = path.join(home, rel);
    mkdirSync(path.dirname(file), { recursive: true });
    writeFileSync(file, body);
  };

  // Not on Windows: reads Mac apps and their settings.
  it.skipIf(process.platform === 'win32')('finds each one by its app or its settings, and reads them', async () => {
    put('Apps/Ghostty.app/Contents/Resources/ghostty/themes/Catppuccin Mocha', CATPPUCCIN);
    put('Apps/Warp.app/Contents/Info.plist', '');
    put('.config/ghostty/config', 'theme = Catppuccin Mocha\nfont-size = 14\nconfig-file = more\n');
    put('.config/ghostty/more', 'font-family = Monaspace Neon\n');
    put('.config/kitty/kitty.conf', 'include theme.conf\nfont_size 12\n');
    put('.config/kitty/theme.conf', 'background #000000\n');
    put('.config/alacritty/alacritty.toml', '[font]\nsize = 11\n');
    put('.wezterm.lua', "return { color_scheme = 'Catppuccin Mocha' }");
    put('.warp/settings.toml', '[appearance]\ntheme = "Mine"\n');
    put('.warp/themes/mine.yaml', "name: Mine\nbackground: '#123456'\n");
    put('Library/Preferences/com.googlecode.iterm2.plist', `<?xml version="1.0"?><plist version="1.0"><dict><key>New Bookmarks</key><array><dict><key>Name</key><string>Default</string><key>Normal Font</key><string>Monaco 12</string></dict></array></dict></plist>`);
    const found = await detectTerminals({ home, appDirs: [path.join(home, 'Apps')], defaults: false, fonts: false, env: {} });
    const by = Object.fromEntries(found.map((f) => [f.app, f]));
    expect(Object.keys(by).sort()).toEqual(['alacritty', 'ghostty', 'iterm2', 'kitty', 'warp', 'wezterm']);
    expect(by['ghostty']).toMatchObject({ installed: true, file: '~/.config/ghostty/config', look: { font: 'Monaspace Neon', fontSize: 14, theme: { name: 'Catppuccin Mocha', colors: { background: '#1e1e2e' } } } });
    expect(by['kitty']).toMatchObject({ installed: false, look: { fontSize: 12, theme: { colors: { background: '#000000' } } } });
    expect(by['alacritty']?.look).toEqual({ fontSize: 11 });
    // WezTerm's built-in schemes come from Ghostty's copy of the same one.
    expect(by['wezterm']?.look?.theme?.colors.background).toBe('#1e1e2e');
    expect(by['warp']).toMatchObject({ installed: true, look: { theme: { name: 'Mine', colors: { background: '#123456' } } } });
    expect(by['iterm2']).toMatchObject({ installed: false, look: { profile: 'Default', font: 'Monaco', fontSize: 12 } });
  });
});
