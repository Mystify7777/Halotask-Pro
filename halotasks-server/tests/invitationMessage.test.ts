import { describe, expect, it } from 'vitest';
import { generateInviteToken, hashInviteToken, INVITE_TOKEN_PATTERN } from '../src/utils/inviteToken';
import { appOrigin, buildInvitationMessage, INVITE_SUBJECT, toSingleLine } from '../src/utils/invitationMessage';

// P3: the invitation e-mail carries two names chosen by the sender; both are treated as hostile.

const build = (inviterName: string, projectName: string) =>
  buildInvitationMessage({ to: 'a@x.test', inviterName, projectName, link: 'https://app.test/invitations/accept#token=T', days: 7 });

describe('invitation tokens', () => {
  it('are 32 random bytes as base64url, all different, and hashed with SHA-256', () => {
    const tokens = Array.from({ length: 100 }, generateInviteToken);
    for (const token of tokens) {
      expect(token).toMatch(INVITE_TOKEN_PATTERN);
      expect(Buffer.from(token, 'base64url')).toHaveLength(32);
    }
    expect(new Set(tokens).size).toBe(100);
    expect(hashInviteToken('abc')).toBe('ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad');
  });
});

describe('the message', () => {
  it('has a fixed subject, says it can be ignored, and has the link in both parts', () => {
    const message = build('Ann', 'Apollo');
    expect(message.subject).toBe(INVITE_SUBJECT);
    for (const part of [message.text, message.html]) {
      expect(part).toContain('Ann invited you');
      expect(part).toContain('you can ignore this email');
      expect(part).toContain('https://app.test/invitations/accept#token=T');
    }
  });

  it('escapes HTML, quotes included, in both names', () => {
    const { html } = build('<img src=x onerror=a()>', '"><a href=\'https://evil.test\'>click</a>&');
    expect(html).not.toMatch(/<img|<a href='|"><a/);
    expect(html).toContain('&lt;img src=x onerror=a()&gt;');
    expect(html).toContain('&quot;&gt;&lt;a href=&#39;https://evil.test&#39;&gt;click&lt;/a&gt;&amp;');
    expect(html.match(/<a /g)).toHaveLength(1);
  });

  it('keeps each name on one line without control, bidirectional or zero-width characters', () => {
    expect(toSingleLine(' A\r\nSubject: x y\tz\u0000‮​⁦w ')).toBe('A Subject: x y zw');
    const { text } = build('Ann\r\n\r\nYour account is locked', 'P\nhttps://evil.test');
    expect(text.split('\n')).toHaveLength(7);
    expect(text.split('\n')[0]).toBe('Ann Your account is locked invited you to the project "P https://evil.test" in HaloTaskPro.');
  });

  it('falls back when a name is empty after cleaning', () => {
    expect(build('​', '  ').text).toContain('Someone invited you to the project "a project"');
  });
});

describe('appOrigin', () => {
  it.each([
    ['https://app.test', 'https://app.test'],
    ['http://localhost:5173/x?y#z', 'http://localhost:5173'],
    [undefined, null],
    ['', null],
    ['app.test', null],
    ['ftp://app.test', null],
    ['javascript:alert(1)', null],
    ['https://user@app.test', null],
    ['https://:pw@app.test', null],
  ])('%j -> %j', (input, expected) => expect(appOrigin(input)).toBe(expected));
});
