// The invitation e-mail (P3). Deliberately plain. The inviter's name and the project name are chosen by whoever sends the
// invitation, and registration does not verify e-mail, so both are treated as hostile: flattened to one line, stripped of
// control and invisible formatting characters, and escaped in the HTML. The description is never included. A name can
// still contain text that a mail client turns into a link; the invitation rate limits bound that.

export const INVITE_ACCEPT_PATH = '/invitations/accept';
export const INVITE_SUBJECT = 'You have been invited to a HaloTaskPro project';

/** APP_BASE_URL's origin when it is a plain http(s) URL without credentials; else null. Never taken from a request. */
export const appOrigin = (appBaseUrl: string | undefined): string | null => {
  if (!appBaseUrl) return null;
  try {
    const url = new URL(appBaseUrl);
    if ((url.protocol !== 'http:' && url.protocol !== 'https:') || url.username !== '' || url.password !== '') return null;
    return url.origin;
  } catch {
    return null;
  }
};

/** The token is in the fragment, which browsers do not send to a server or in Referer. */
export const inviteLink = (origin: string, token: string): string => `${origin}${INVITE_ACCEPT_PATH}#token=${token}`;

// Line breaks and tabs become spaces first; what is left of control and format characters (including the bidirectional
// overrides and zero-width characters) is removed.
export const toSingleLine = (value: string): string =>
  value.replace(/\s+/g, ' ').replace(/[\p{Cc}\p{Cf}]/gu, '').trim();

const escapeHtml = (value: string): string =>
  value.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;').replace(/'/g, '&#39;');

export function buildInvitationMessage(input: { to: string; inviterName: string; projectName: string; link: string; days: number }) {
  const inviter = toSingleLine(input.inviterName) || 'Someone';
  const project = toSingleLine(input.projectName) || 'a project';
  const lines = [
    `${inviter} invited you to the project "${project}" in HaloTaskPro.`,
    `To join, sign in with the account for ${input.to} and open this link. It works once and expires in ${input.days} days.`,
  ];
  const ignore = 'If you did not expect this invitation, you can ignore this email.';

  return {
    to: input.to,
    subject: INVITE_SUBJECT,
    text: [lines[0], '', lines[1], '', input.link, '', ignore].join('\n'),
    html: [
      '<div style="font-family: Arial, sans-serif; color: #1f2937; line-height: 1.5;">',
      ...lines.map((line) => `<p>${escapeHtml(line)}</p>`),
      `<p><a href="${escapeHtml(input.link)}">Open the invitation</a></p>`,
      `<p>${ignore}</p>`,
      '</div>',
    ].join(''),
  };
}
