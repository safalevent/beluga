/** The install script on the latest release: installing again is updating. */
export const INSTALL_URL = 'https://github.com/beluga-labs/beluga/releases/latest/download/install.sh';

/** The line people paste to install (or update) Beluga on a server or any computer without the app. Browser-safe. */
export const INSTALL_LINE = `curl -fsSL ${INSTALL_URL} | sh`;
