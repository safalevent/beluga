/** The private share friends fetch room images from (only copies of images sent to the room). Older Belugas ask for it by this name: it never changes. */
export const ATTACHMENT_SHARE = 'klaud-attachments';
/** Link scheme for an image in a chat message: beluga-attachment:<owner peer id>/<file name>. */
export const ATTACHMENT_SCHEME = 'beluga-attachment:';
/** The scheme from before the app was called Beluga: saved chats have it, and it is the only one older Belugas read. */
export const LEGACY_ATTACHMENT_SCHEME = 'klaud-attachment:';
/** Either scheme, for a regular expression (one group of its own is not captured). */
export const ATTACHMENT_SCHEME_PATTERN = '(?:beluga|klaud)-attachment:';

/** What follows the scheme in an image link's target ("<owner>/<file>"), new or old; undefined for anything else. */
export function attachmentRest(href: string): string | undefined {
  const scheme = [ATTACHMENT_SCHEME, LEGACY_ATTACHMENT_SCHEME].find((s) => href.startsWith(s));
  return scheme && href.slice(scheme.length);
}

/** Whether a text may link an image (new or old scheme). */
export const mentionsAttachment = (text: string): boolean => text.includes(ATTACHMENT_SCHEME) || text.includes(LEGACY_ATTACHMENT_SCHEME);

const NEW_TARGET = new RegExp(`\\]\\(${ATTACHMENT_SCHEME}(?=[^)\\s/]+/)`, 'g');

/**
 * Words on their way to another computer: its Beluga may be from before `beluga-attachment:` and
 * read only the old scheme, so image links go out with that one. This version reads both.
 */
export const withLegacyLinks = (text: string): string => (text.includes(ATTACHMENT_SCHEME) ? text.replace(NEW_TARGET, `](${LEGACY_ATTACHMENT_SCHEME}`) : text);
