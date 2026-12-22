/**
 * The desktop as a tool Beluga installs on a factory (BLG-1664): TigerVNC's Xvnc and Xfce, the same
 * packages a computer's own Set Up uses for its desktop (machines/setup-model.ts). It is one more tool
 * on the fixed list (install.ts TOOLS), so `factory.setup.install` with `desktop` installs it, admins
 * only (member-coverage.ts), and the Set Up checklist says whether it's there. The factory's page
 * opens it through the factory's own Desktop (machines/desktop).
 */

/** What says it's there: the desktop's server (a session starts only with it, desktop/model.ts). */
export const DESKTOP_BIN = 'Xvnc';

/** Its packages: TigerVNC's Xvnc and vncpasswd, Xfce and its terminal, and D-Bus for the session. No prompts. */
const APT = 'sudo DEBIAN_FRONTEND=noninteractive apt-get install -y --no-install-recommends tigervnc-standalone-server tigervnc-tools xfce4 xfce4-terminal dbus-x11';
const DNF = 'sudo dnf install -y tigervnc-server xfce4-session xfwm4 xfdesktop xfce4-panel xfce4-terminal dbus-x11';

export const DESKTOP_TOOL = {
  label: 'Desktop',
  bin: DESKTOP_BIN,
  how: { apt: { command: APT, admin: true }, dnf: { command: DNF, admin: true } },
} as const;
